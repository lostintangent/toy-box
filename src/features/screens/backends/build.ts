import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { buildLinuxBackend } from "./linux/build";
import { buildMacosBackend } from "./macos/build";

export const SCREEN_BACKEND_DIRECTORY = "screen-backend";
export const SCREEN_BACKEND_EXECUTABLE = "ToyBoxScreens";
export const SCREEN_BACKEND_REQUIREMENT =
  "Screen sharing currently requires an Apple silicon Mac running macOS 14.2+, or Linux with X11.";

/** Whether this host can build and run the backend: Swift on an Apple silicon Mac, Rust on Linux. */
export const SCREEN_BACKEND_SUPPORTED =
  (process.platform === "darwin" && process.arch === "arm64") || process.platform === "linux";

/** Compiles the backend, unless it was already built from its current source. */
export async function buildScreenBackend(destination?: string, benchmark = false): Promise<string> {
  if (!SCREEN_BACKEND_SUPPORTED) throw new Error(SCREEN_BACKEND_REQUIREMENT);

  const root =
    destination ??
    Bun.fileURLToPath(new URL(`../../../../.nitro/${SCREEN_BACKEND_DIRECTORY}`, import.meta.url));
  const executable = join(root, `${SCREEN_BACKEND_EXECUTABLE}${benchmark ? "Benchmark" : ""}`);
  // A running backend keeps its executable busy, so the new one is built beside it.
  const output = `${executable}.new`;

  const build =
    process.platform === "linux" ? buildLinuxBackend(output) : buildMacosBackend(output, benchmark);
  const inputs = [...build.inputs, Bun.fileURLToPath(import.meta.url)];
  const built = Bun.file(executable);
  if (
    (await built.exists()) &&
    inputs.every((input) => Bun.file(input).lastModified < built.lastModified)
  )
    return executable;

  await mkdir(root, { recursive: true });
  for (const command of build.commands) {
    const process = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
    const [exitCode, stdout, stderr] = await Promise.all([
      process.exited,
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ]);
    if (exitCode !== 0)
      throw new Error(`Screen backend build failed (${command[0]}):\n${stdout}${stderr}`);
  }
  await rename(output, executable);
  return executable;
}

if (import.meta.main) console.log(await buildScreenBackend(process.argv[2]));
