import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { disableIdleTimeout } from "@/shared/server/http";
import {
  getProviderCatalog as readProviderCatalog,
  getProviderVersions as readProviderVersions,
  getSessionProvider,
  updateProvider as runProviderUpdate,
} from "./index";

export const getProviderCatalog = createServerFn({ method: "GET" }).handler(() =>
  readProviderCatalog(),
);

export const getProviderVersions = createServerFn({ method: "GET" }).handler(() =>
  readProviderVersions(),
);

export const updateProvider = createServerFn({ method: "POST" })
  .validator(z.string())
  .handler(({ data }) => {
    disableIdleTimeout(getRequest());
    return runProviderUpdate(data);
  });

export const getProviderSubscription = createServerFn({ method: "GET" })
  .validator(z.string())
  // Query data cannot be undefined, so an account without a subscription reads as null.
  .handler(async ({ data }) => (await getSessionProvider(data).readSubscription()) ?? null);
