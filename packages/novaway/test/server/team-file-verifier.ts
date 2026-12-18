// Keep the same regular-file check on cmd.exe and POSIX shells.
export function teamFileVerifier(file: "refund" | "policy" | "doc") {
  return {
    kind: "command",
    run: `bun -e "process.exit(require('node:fs').statSync('src/${file}.md',{throwIfNoEntry:false})?.isFile() ? 0 : 1)"`,
    timeoutMs: 30_000,
  }
}
