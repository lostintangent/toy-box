import { join } from "node:path";

const crate = Bun.fileURLToPath(new URL("./", import.meta.url));
/** Kept in `.nitro`, so builds and tests share compiled dependencies. */
const target = Bun.fileURLToPath(
  new URL("../../../../../.nitro/screen-backend-cargo/", import.meta.url),
);

/** Cargo's command for the Rust backend, such as `build` or `test`. */
export const cargo = (command: string) => [
  "cargo",
  command,
  "--release",
  "--locked",
  "--manifest-path",
  join(crate, "Cargo.toml"),
  "--target-dir",
  target,
];

/** Compiles the Rust backend to `output`. */
export function buildLinuxBackend(output: string) {
  const sources = [...new Bun.Glob("src/*.rs").scanSync(crate)].map((path) => join(crate, path));
  return {
    inputs: [
      join(crate, "Cargo.toml"),
      join(crate, "Cargo.lock"),
      ...sources,
      Bun.fileURLToPath(import.meta.url),
    ],
    commands: [cargo("build"), ["cp", join(target, "release", "ToyBoxScreens"), output]],
  };
}
