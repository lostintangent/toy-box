import { expect, test } from "bun:test";
import { invokeRoute, openTestDatabase } from "@/server/testFixtures";
import { Route } from "./push/$registrationID";

test("registering answers 201 for a new install and 204 after, which the phone acts on", async () => {
  await openTestDatabase();
  const register = () =>
    invokeRoute(
      Route,
      new Request("http://127.0.0.1", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "1122", environment: "sandbox" }),
      }),
      { registrationID: "00000000-0000-4000-8000-000000000001" },
    );
  expect((await register()).status).toBe(201);
  expect((await register()).status).toBe(204);
});
