#!/usr/bin/env bun
/**
 * factory-board MCP server: the swarm board exposed as MCP tools.
 *
 * The tools are in src/mcp/board-tools.ts; the `board` CLI (bin/board.ts)
 * works on the same board.
 *
 * Env:
 *   BOARD_QDRANT_URL   default $QDRANT_URL or http://localhost:6333
 *   BOARD_COLLECTION   default factory-swarm
 *   BOARD_AGENT        default $USER
 *   BOARD_CLAIM_TTL_MINUTES  default 120
 */
import { boardSettings, openBoard } from "../src/board/connect.ts";
import { boardTools } from "../src/mcp/board-tools.ts";
import { serveStdio } from "../src/mcp/stdio.ts";

const settings = boardSettings();
await serveStdio({ name: "factory-board", version: "1.0.0", tools: boardTools(openBoard(settings), settings) });
