import { parseSerializedModelConfiguration } from "@providers/model";
import type { Automation, AutomationOptions } from "../model";
import { inStateTransaction } from "@/server/database";
import { nextCronOccurrence } from "@/shared/cron";

export class AutomationDatabase {
  constructor(private readonly db: Bun.SQL) {}

  async list(): Promise<Automation[]> {
    const rows = await this.db<AutomationRow[]>`
      SELECT * FROM automations ORDER BY updated_at DESC, id
    `;
    return rows.map(automationFromRow);
  }

  async get(automationId: string): Promise<Automation | null> {
    const [row] = await this.db<AutomationRow[]>`
      SELECT * FROM automations WHERE id = ${automationId}
    `;
    return row ? automationFromRow(row) : null;
  }

  async create(input: AutomationOptions): Promise<Automation> {
    const id = crypto.randomUUID();
    const columns = automationColumns(input);
    await this.db`
      INSERT INTO automations ${this.db({ id, created_at: columns.updated_at, ...columns })}
    `;

    return {
      id,
      ...input,
      createdAt: columns.updated_at,
      updatedAt: columns.updated_at,
      nextRunAt: columns.next_run_at,
    };
  }

  async update(automationId: string, input: AutomationOptions): Promise<Automation | null> {
    const [row] = await this.db<AutomationRow[]>`
      UPDATE automations SET ${this.db(automationColumns(input))}
      WHERE id = ${automationId}
      RETURNING *
    `;
    return row ? automationFromRow(row) : null;
  }

  async delete(automationId: string): Promise<boolean> {
    const rows = await this.db<{ id: string }[]>`
      DELETE FROM automations WHERE id = ${automationId} RETURNING id
    `;
    return rows.length > 0;
  }

  /** Advancing `nextRunAt` inside the claim keeps an overlapping tick from claiming the same run. */
  async claimDue(): Promise<Automation[]> {
    const now = new Date();
    const nowIso = now.toISOString();
    return inStateTransaction(this.db, async (db) => {
      const rows = await db<AutomationRow[]>`
        SELECT * FROM automations WHERE next_run_at <= ${nowIso} ORDER BY next_run_at ASC
      `;

      for (const row of rows) {
        const nextRunAt = nextCronOccurrence(row.cron, now).toISOString();
        await db`UPDATE automations SET next_run_at = ${nextRunAt} WHERE id = ${row.id}`;
        row.next_run_at = nextRunAt;
      }

      return rows.map(automationFromRow);
    });
  }
}

type AutomationRow = {
  id: string;
  title: string;
  prompt: string;
  model_configuration: string;
  cron: string;
  created_at: string;
  updated_at: string;
  next_run_at: string;
  cwd: string | null;
};

/** The editable columns, with the edit time and the next occurrence after it. */
function automationColumns({ model, cwd, ...input }: AutomationOptions) {
  const now = new Date();
  return {
    ...input,
    model_configuration: JSON.stringify(model),
    // Null, not undefined, so clearing the directory writes NULL instead of skipping the column.
    cwd: cwd ?? null,
    updated_at: now.toISOString(),
    next_run_at: nextCronOccurrence(input.cron, now).toISOString(),
  };
}

function automationFromRow(row: AutomationRow): Automation {
  const model = parseSerializedModelConfiguration(row.model_configuration);
  if (!model?.name) {
    throw new Error("Automation model configuration is missing a model");
  }

  return {
    id: row.id,
    title: row.title,
    prompt: row.prompt,
    model,
    cron: row.cron,
    cwd: row.cwd ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    nextRunAt: row.next_run_at,
  };
}
