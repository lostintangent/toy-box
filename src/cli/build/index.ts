import { mkdtemp, rm } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import ts from "app-typescript";
import { APP_DEPENDENCIES } from "../../features/apps/runtime";
import { readCompilerOptions } from "../../features/apps/server/compiler/config";
import {
  buildScreenBackend,
  SCREEN_BACKEND_DIRECTORY,
  SCREEN_BACKEND_SUPPORTED,
} from "../../features/screens/backends/build";

async function buildCli(): Promise<void> {
  const projectRoot = resolve(Bun.fileURLToPath(new URL("../../../", import.meta.url)));
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "toy-box-build-"));
  // The standalone app compiler finds this basename below Bun's virtual root (`typecheck.ts`).
  const appTypeLibrary = join(temporaryDirectory, "app-type-library");
  const screenBackend = join(temporaryDirectory, SCREEN_BACKEND_DIRECTORY);

  try {
    await writeAppTypeLibrary(projectRoot, appTypeLibrary);
    if (SCREEN_BACKEND_SUPPORTED) await buildScreenBackend(screenBackend);

    const result = await Bun.build({
      entrypoints: [join(projectRoot, "src/cli/index.ts")],
      minify: true,
      throw: false,
      compile: {
        outfile: join(projectRoot, "toy-box"),
        assets: [
          join(projectRoot, ".output/server/public"),
          appTypeLibrary,
          ...(SCREEN_BACKEND_SUPPORTED ? [screenBackend] : []),
        ],
      },
    });

    if (!result.success) {
      throw new Error(result.logs.map((log) => log.message).join("\n"));
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

const COMPILER_TYPE_PACKAGES = [
  "app-typescript",
  "csstype",
  "framer-motion",
  "json-schema-to-ts",
  "motion-dom",
  "motion-utils",
  "ts-algebra",
] as const;

const APP_SDK_SOURCE = "src/features/apps/sdk.ts";

export async function writeAppTypeLibrary(projectRoot: string, destination: string): Promise<void> {
  const runtimeTypePackages = Object.values(APP_DEPENDENCIES).flatMap((dependency) =>
    "typePackage" in dependency ? [dependency.typePackage] : [],
  );
  const files = ["tsconfig.json", ...getAppSdkTypeSources(projectRoot)];
  for (const packageName of new Set([...runtimeTypePackages, ...COMPILER_TYPE_PACKAGES])) {
    const packageRoot = join("node_modules", packageName);
    files.push(join(packageRoot, "package.json"));

    for await (const path of new Bun.Glob("**/*.d.{ts,cts}").scan({
      cwd: join(projectRoot, packageRoot),
      onlyFiles: true,
    })) {
      files.push(join(packageRoot, path));
    }
  }

  await Promise.all(
    files.map((path) => Bun.write(join(destination, path), Bun.file(join(projectRoot, path)))),
  );
}

/** The standalone compiler carries exactly the local source graph exported by the app SDK. */
function getAppSdkTypeSources(projectRoot: string): string[] {
  const sourceRoot = `${join(projectRoot, "src")}${sep}`;
  return ts
    .createProgram([join(projectRoot, APP_SDK_SOURCE)], readCompilerOptions(projectRoot))
    .getSourceFiles()
    .map((source) => resolve(source.fileName))
    .filter((path) => path.startsWith(sourceRoot))
    .map((path) => relative(projectRoot, path))
    .sort();
}

if (import.meta.main) await buildCli();
