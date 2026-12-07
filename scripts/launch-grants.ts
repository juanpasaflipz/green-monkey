/**
 * Launch trial grants, read-only: `npx tsx scripts/launch-grants.ts [--operator "<name>"]`.
 *
 * While Stripe trials stay off, the Green Monkey team grants the
 * PRO_OFFER.trialDays Pro trial per restaurant with the support CLI. This lists
 * every restaurant without current Pro and prints, for each one still inside
 * its trial window, the ready-to-run `grant-entitlement` command.
 *
 * The trial starts when the organization signed up (one trial per organization,
 * docs/PLANS_AND_SIGNUP.md): its first DPA acceptance, written in the same
 * transaction that creates the restaurant. Without one (signup while the legal
 * documents were unpublished) it falls back to the owner account's creation,
 * which is never later than the restaurant's, and says so. A grant ends at
 * 04:00 restaurant time on `--until`, the start's local date plus trialDays.
 *
 * Connects with SUPPORT_DATABASE_URL (a gm_support member, checked like the
 * support CLI) inside a READ ONLY transaction: it never writes, not even a
 * support_actions row. The printed commands do the writing, one confirmation
 * and one audited action each.
 */
import "dotenv/config";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { poolOptions, withoutParams } from "../server/db-support.js";
import type { Tx } from "../server/db.js";
import { PRO_OFFER, accessPlan, type Entitlement } from "../shared/plans.js";
import {
  SupportError,
  checkSupportRole,
  validateSupportArgs,
} from "./support-commands.js";

export const LAUNCH_TICKET = "LAUNCH-TRIAL";
export const LAUNCH_REASON = `Prueba Pro de ${PRO_OFFER.trialDays} días desde el alta del restaurante (lanzamiento)`;

export type LaunchRow = {
  tenant_id: string;
  name: string;
  organization_id: string;
  owner_email: string | null;
  activation_pending: boolean;
  stripe_bound: boolean;
  /** Trial start: first DPA acceptance, else the owner account's creation. */
  started_at: Date | null;
  started_from: "dpa" | "account" | null;
  /** started_at's local date in the restaurant's timezone, plus trialDays. */
  until: string | null;
  /** When a grant to `until` ends: 04:00 restaurant time that day. */
  ends_at: Date | null;
  status: Entitlement["status"] | null;
  access_until: Date | null;
  source: Entitlement["source"] | null;
};

export type LaunchGrant =
  | { kind: "grant"; row: LaunchRow; command: string }
  | {
      kind: "skip";
      row: LaunchRow;
      reason:
        | "stripe_bound"
        | "had_entitlement"
        | "no_start_date"
        | "trial_window_over";
    };

/** Restaurants without current Pro, oldest signup first. */
export async function launchRows(
  sql: postgres.Sql,
  now: Date = new Date(),
): Promise<LaunchRow[]> {
  const rows = (await sql.begin("read only", async (raw) => {
    const tx = raw as Tx;
    await tx`set local statement_timeout='10s'`;
    return tx`
      with start as (
        select r.id as tenant_id, r.name, r.timezone, r.activation_pending,
          r.organization_id, a.email as owner_email,
          exists(select 1 from billing_locations b where b.tenant_id=r.id) as stripe_bound,
          (select min(l.accepted_at) from legal_acceptances l
            where l.organization_id=r.organization_id and l.document='dpa') as dpa_at,
          a.created_at as account_at,
          e.status, e.access_until, e.source
        from restaurants r
        join organizations o on o.id=r.organization_id
        left join owner_accounts a on a.id=o.created_by_account
        left join restaurant_entitlements e on e.tenant_id=r.id
      )
      , trial as (
        select *, coalesce(dpa_at, account_at) as started_at,
          (coalesce(dpa_at, account_at) at time zone timezone)::date + ${PRO_OFFER.trialDays}::int as until
        from start
      )
      select tenant_id, name, organization_id, owner_email, activation_pending, stripe_bound,
        started_at,
        case when dpa_at is not null then 'dpa' when account_at is not null then 'account' end as started_from,
        until::text as until,
        (until + time '04:00') at time zone timezone as ends_at,
        status, access_until, source
      from trial
      order by started_at nulls first, name, tenant_id`;
  })) as unknown as LaunchRow[];
  return rows.filter(
    (r) =>
      accessPlan(
        r.status && r.source
          ? {
              status: r.status,
              accessUntil: r.access_until?.toISOString() ?? null,
              source: r.source,
            }
          : null,
        now.getTime(),
      ) !== "pro",
  );
}

/**
 * The command for each row, or why there is none. A restaurant that already
 * had an entitlement (an ended grant, a lapsed or canceled subscription) is
 * never re-granted automatically: that is a support decision.
 */
export function planLaunchGrants(
  rows: readonly LaunchRow[],
  operator: string,
  now: Date = new Date(),
): LaunchGrant[] {
  return rows.map((row): LaunchGrant => {
    if (row.stripe_bound) return { kind: "skip", row, reason: "stripe_bound" };
    if (row.status !== null)
      return { kind: "skip", row, reason: "had_entitlement" };
    if (!row.until || !row.ends_at)
      return { kind: "skip", row, reason: "no_start_date" };
    if (row.ends_at.getTime() <= now.getTime())
      return { kind: "skip", row, reason: "trial_window_over" };
    const argv = {
      tenant: row.tenant_id,
      until: row.until,
      operator,
      ticket: LAUNCH_TICKET,
      reason: LAUNCH_REASON,
    };
    try {
      // The same validation the support CLI runs, so every printed command is accepted.
      validateSupportArgs("grant-entitlement", argv, now);
    } catch (error) {
      if (
        error instanceof SupportError &&
        error.code === "support_grant_in_past"
      )
        return { kind: "skip", row, reason: "trial_window_over" };
      throw error;
    }
    const command = [
      "npm run support -- grant-entitlement",
      `--tenant ${argv.tenant}`,
      `--until ${argv.until}`,
      `--operator ${shellQuote(operator)}`,
      `--ticket ${LAUNCH_TICKET}`,
      `--reason ${shellQuote(LAUNCH_REASON)}`,
    ].join(" ");
    return { kind: "grant", row, command };
  });
}

const shellQuote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

const SKIP_TEXT: Record<
  Extract<LaunchGrant, { kind: "skip" }>["reason"],
  string
> = {
  stripe_bound: "bound to Stripe billing; grant-entitlement refuses it",
  had_entitlement: "had Pro before; re-grant only as a support decision",
  no_start_date: "no signup date readable; check with lookup",
  trial_window_over: `its ${PRO_OFFER.trialDays} days from signup are over`,
};

export function formatLaunchGrants(plan: readonly LaunchGrant[]): string[] {
  const lines: string[] = [];
  const grants = plan.filter((p) => p.kind === "grant");
  const skips = plan.filter((p) => p.kind === "skip");
  const describe = (r: LaunchRow) =>
    [
      `${r.name} (${r.tenant_id})`,
      `owner ${r.owner_email ?? "—"}`,
      `created ${r.started_at ? r.started_at.toISOString() : "—"}${r.started_from === "account" ? " (owner account date: no DPA on file)" : ""}`,
      ...(r.activation_pending ? ["activation pending"] : []),
    ].join(" · ");
  lines.push(
    `${grants.length} restaurant(s) to grant (${PRO_OFFER.trialDays} days from signup, ends 04:00 restaurant time on --until):`,
  );
  for (const g of grants) lines.push("", `# ${describe(g.row)}`, g.command);
  if (skips.length) {
    lines.push("", `${skips.length} without Pro and no command:`);
    for (const s of skips)
      lines.push(
        `- ${describe(s.row)}${s.row.status ? ` · was ${s.row.status} (${s.row.source}) until ${s.row.access_until?.toISOString() ?? "—"}` : ""} · ${SKIP_TEXT[s.reason]}`,
      );
  }
  return lines;
}

async function main(argv: string[]): Promise<number> {
  const url = process.env.SUPPORT_DATABASE_URL;
  if (!url) throw new SupportError("support_database_url_required");
  const at = argv.indexOf("--operator");
  const operator = at >= 0 ? (argv[at + 1] ?? "").trim() : "";
  if (argv.some((a) => a.startsWith("--") && a !== "--operator"))
    throw new SupportError("support_argument_invalid");
  const target = new URL(url);
  const sql = postgres(
    withoutParams(target).href,
    poolOptions(target, { max: 1, applicationName: "gm-launch-grants" }),
  );
  try {
    await checkSupportRole(sql, process.env);
    const now = new Date();
    const plan = planLaunchGrants(
      await launchRows(sql, now),
      operator || "<operator>",
      now,
    );
    for (const line of formatLaunchGrants(plan))
      process.stdout.write(line + "\n");
    if (!operator && plan.some((p) => p.kind === "grant"))
      process.stdout.write(
        '\nReplace <operator> with your name, or rerun with --operator "<name>".\n',
      );
    return 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

function invokedDirectly() {
  try {
    return (
      Boolean(process.argv[1]) &&
      import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
    );
  } catch {
    return false;
  }
}
if (invokedDirectly())
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      (error instanceof SupportError
        ? error.code
        : `launch_grants_failed: ${(error as Error).message}`) + "\n",
    );
    process.exitCode = 1;
  }
