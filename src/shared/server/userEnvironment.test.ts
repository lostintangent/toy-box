import { expect, onTestFinished, test } from "bun:test";
import { userEnvironment } from "./userEnvironment";

test("the user's processes get the server's environment without the variables describing its process", () => {
  const saved = { ...process.env };
  onTestFinished(() => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, saved);
  });
  Object.assign(process.env, {
    NODE_ENV: "production",
    NITRO_PORT: "3100",
    NITRO_HOST: "127.0.0.1",
    TERM_PROGRAM: "Apple_Terminal",
    TERM_PROGRAM_VERSION: "466",
    TERM_SESSION_ID: "6A1F0C2E-5B7D-4E2A-9C3B-1D8E4F6A2B9C",
    DISPLAY: ":99",
    PATH: "/usr/bin",
  });

  const environment = userEnvironment();

  expect(environment).not.toContainAnyKeys([
    "NODE_ENV",
    "NITRO_PORT",
    "NITRO_HOST",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "TERM_SESSION_ID",
  ]);
  expect(environment).toMatchObject({ DISPLAY: ":99", PATH: "/usr/bin" });
  expect(process.env.NODE_ENV).toBe("production");
});
