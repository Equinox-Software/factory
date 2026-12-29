import { join } from "node:path";
import type { AssignResult, Board } from "../board/board.ts";
import { FACTORY_ROOT } from "../shared/paths.ts";
import type { BoardPromptInfo } from "./implementer-prompt.ts";

/**
 * The shared board, seen from one task. Its failures never fail a factory
 * run: the board is coordination, not the work itself.
 */
export class TaskBoard {
  constructor(
    private readonly board: Board | undefined,
    private readonly task: string,
    private readonly log: (line: string) => void,
  ) {}

  /** Tells everybody and claims the task; null when the board cannot say. */
  async claim(title: string): Promise<AssignResult | null> {
    await this.attempt((board) => board.announce(`picked ${this.task} "${title}"`));
    return this.attempt((board) => board.assign(this.task, { text: title }));
  }

  async release(): Promise<void> {
    await this.attempt((board) => board.release(this.task));
  }

  async note(text: string): Promise<void> {
    await this.attempt((board) => board.note(text, { task: this.task }));
  }

  async landed(summary: string): Promise<void> {
    await this.attempt((board) => board.landed(this.task, summary));
  }

  /** How the implementer reaches the board. */
  promptInfo(): BoardPromptInfo | undefined {
    if (!this.board) return undefined;
    const { url, collection } = this.board.describe();
    const env = [
      ...(url ? [`BOARD_QDRANT_URL=${url}`] : []),
      ...(collection ? [`BOARD_COLLECTION=${collection}`] : []),
      "BOARD_AGENT=implementer",
    ].join(" ");
    return {
      url: url ?? "(Qdrant)",
      collection: collection ?? "factory-swarm",
      agent: "implementer",
      task: this.task,
      command: `${env} bun ${join(FACTORY_ROOT, "bin", "board.ts")}`,
    };
  }

  private async attempt<T>(operation: (board: Board) => Promise<T>): Promise<T | null> {
    if (!this.board) return null;
    try {
      return await operation(this.board);
    } catch (error) {
      this.log(`board: ${(error as Error).message}`);
      return null;
    }
  }
}
