import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { disableIdleTimeout } from "@/shared/server/http";
import {
  getProviderCatalog as readProviderCatalog,
  getProviderSubscription as readProviderSubscription,
  getProviderVersions as readProviderVersions,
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
  .handler(({ data }) => readProviderSubscription(data));
