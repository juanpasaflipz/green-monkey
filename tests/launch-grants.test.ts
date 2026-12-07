import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  LAUNCH_TICKET,
  formatLaunchGrants,
  planLaunchGrants,
  type LaunchRow,
} from "../scripts/launch-grants";
import {
  parseSupportArgs,
  validateSupportArgs,
} from "../scripts/support-commands";
import { PRO_OFFER } from "../shared/plans";

const now = new Date("2026-12-07T15:00:00Z");
const row = (o: Partial<LaunchRow> = {}): LaunchRow => ({
  tenant_id: "10000000-0000-4000-8000-000000000001",
  name: "Taquería Ejemplo",
  organization_id: "20000000-0000-4000-8000-000000000002",
  owner_email: "owner@example.com",
  activation_pending: false,
  stripe_bound: false,
  started_at: new Date("2026-12-07T14:00:00Z"),
  started_from: "dpa",
  until: "2027-01-06",
  ends_at: new Date("2027-01-06T10:00:00Z"),
  status: null,
  access_until: null,
  source: null,
  ...o,
});
/** Splits the printed command the way the operator's shell will. */
const shellArgs = (command: string) =>
  execFileSync("sh", [
    "-c",
    `set -- ${command.replace(/^npm run support -- /, "")}; printf '%s\\0' "$@"`,
  ])
    .toString()
    .split("\0")
    .slice(0, -1);

describe("launch trial grants (read-only planner)", () => {
  it("prints a grant command the support CLI accepts, ending trialDays after signup", () => {
    expect(PRO_OFFER.trialDays).toBe(30);
    const [p] = planLaunchGrants([row()], "Operadora O'Prueba", now);
    expect(p.kind).toBe("grant");
    if (p.kind !== "grant") return;
    const { command, flags } = parseSupportArgs(shellArgs(p.command));
    expect(command).toBe("grant-entitlement");
    const v = validateSupportArgs(command, flags, now);
    expect(v.request).toEqual({
      command: "grant-entitlement",
      tenant: row().tenant_id,
      until: "2027-01-06",
    });
    expect(v.operator).toMatchObject({
      label: "Operadora O'Prueba",
      ticket: LAUNCH_TICKET,
    });
    expect(v.yes).toBe(false);
  });

  it("never prints a command for Stripe-bound, previously entitled, undated or ended trials", () => {
    const plan = planLaunchGrants(
      [
        row({ stripe_bound: true }),
        row({
          status: "active",
          source: "support",
          access_until: new Date("2026-12-01T10:00:00Z"),
        }),
        row({ until: null, ends_at: null, started_at: null }),
        // Signed up 30 days ago: the grant would end at 04:00 today, already past.
        row({
          until: "2026-12-07",
          ends_at: new Date("2026-12-07T10:00:00Z"),
        }),
      ],
      "Operadora",
      now,
    );
    expect(plan.map((p) => (p.kind === "skip" ? p.reason : p.kind))).toEqual([
      "stripe_bound",
      "had_entitlement",
      "no_start_date",
      "trial_window_over",
    ]);
  });

  it("lists every restaurant with tenant, name, owner email and created date", () => {
    const lines = formatLaunchGrants(
      planLaunchGrants(
        [row(), row({ stripe_bound: true, started_from: "account" })],
        "Operadora",
        now,
      ),
    ).join("\n");
    expect(lines).toContain(
      "Taquería Ejemplo (10000000-0000-4000-8000-000000000001) · owner owner@example.com · created 2026-12-07T14:00:00.000Z",
    );
    expect(lines).toContain("1 restaurant(s) to grant");
    expect(lines).toContain("owner account date: no DPA on file");
    expect(lines).toContain("bound to Stripe billing");
  });
});
