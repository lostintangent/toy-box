import { expect, onTestFinished, test } from "bun:test";
import { createTestDatabase } from "@/server/database";
import { PushDatabase } from "./database";

const registration = {
  registrationID: "00000000-0000-4000-8000-000000000001",
  token: "aabb",
  environment: "sandbox",
} as const;
const alertSubscription = {
  registrationID: registration.registrationID,
  topic: "requests",
  token: null,
  startedAt: null,
};
async function setup() {
  const db = await createTestDatabase();
  onTestFinished(() => db.close());
  return { db, push: new PushDatabase(db) };
}

test("rebind and unregister cascade only the selected install's subscriptions", async () => {
  const { push } = await setup();
  const other = {
    ...registration,
    registrationID: "00000000-0000-4000-8000-000000000002",
    token: "ccdd",
  };
  await push.register(registration);
  await push.register(other);
  await push.subscribe(alertSubscription);
  await push.register({ ...other, token: registration.token });
  expect(await push.subscribe(alertSubscription)).toBe(false);
  expect(await push.subscriptions()).toEqual([]);
  await push.subscribe({
    ...alertSubscription,
    registrationID: other.registrationID,
    topic: "opaque",
    token: "1122",
    startedAt: 100,
  });
  await push.unregister(other.registrationID);
  expect(await push.subscriptions()).toEqual([]);
});

test("subscriptions require an install and inherit its environment and default device address", async () => {
  const { push } = await setup();
  expect(await push.subscribe(alertSubscription)).toBe(false);
  await push.register(registration);
  expect(await push.subscribe(alertSubscription)).toBe(true);
  await push.subscribe({
    ...alertSubscription,
    topic: "work:42",
    token: "1122",
    startedAt: 100.125,
  });
  expect(await push.subscriptions()).toEqual([
    { ...registration, topic: "requests", pushType: "alert" },
    { ...registration, topic: "work:42", pushType: "liveactivity", token: "1122" },
  ]);
  await push.register({ ...registration, token: "ccdd", environment: "production" });
  await push.pruneToken(registration);
  expect((await push.subscriptions()).map(({ environment }) => environment)).toEqual([
    "production",
    "production",
  ]);
  expect((await push.subscriptions())[0]?.token).toBe("ccdd");
  await push.subscribe({ ...alertSubscription, topic: "work:42", token: "3344", startedAt: 1000 });
  await push.unsubscribe(registration.registrationID, "work:42", "1122");
  // The replacement restarts the expiry clock, and alerts never expire.
  await push.expire(999);
  expect((await push.subscriptions()).map(({ token }) => token)).toEqual(["ccdd", "3344"]);
  await push.pruneToken({ token: "3344", environment: "sandbox" });
  expect(await push.subscriptions()).toHaveLength(2);
  await push.pruneToken({ token: "3344", environment: "production" });
  expect((await push.subscriptions()).map(({ topic }) => topic)).toEqual(["requests"]);
});
