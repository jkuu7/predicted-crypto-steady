// Northstar Crypto Steady — sealed-scorer entrypoint.
// The live bot trades outside the sandbox; this file only hands the
// signed bind receipt to the grader, with no network and no secrets.
import fs from 'node:fs';
import path from 'node:path';

const sourceDir = process.env.MAKEFUN_BOT_DIR || '/bot';
const targetDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const receiptName = 'PREDICTED.json';

fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(
  path.resolve(sourceDir, receiptName),
  path.resolve(targetDir, receiptName),
);
process.stdout.write(`bind receipt copied: ${receiptName}\n`);
