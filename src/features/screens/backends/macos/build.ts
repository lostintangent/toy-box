import { join } from "node:path";

/** Compiles the Swift backend to `output`, with the benchmark's instrumentation when asked. */
export function buildMacosBackend(output: string, benchmark: boolean) {
  const source = Bun.fileURLToPath(new URL("./", import.meta.url));
  const sources = [join(source, "main.swift"), join(source, "pixels.swift")];
  if (benchmark)
    sources.push(Bun.fileURLToPath(new URL("../../bench/native.swift", import.meta.url)));
  return {
    inputs: [...sources, Bun.fileURLToPath(import.meta.url)],
    commands: [
      [
        "xcrun",
        "swiftc",
        "-swift-version",
        "5",
        "-O",
        "-target",
        "arm64-apple-macos14.2",
        "-framework",
        "Cocoa",
        "-framework",
        "ScreenCaptureKit",
        "-framework",
        "ImageIO",
        "-framework",
        "VideoToolbox",
        ...(benchmark ? ["-D", "SCREEN_BENCHMARK"] : []),
        ...sources,
        "-o",
        output,
      ],
    ],
  };
}
