import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolveSessionStatus } from "./server/status";
import { readSessionTelemetry } from "./server/telemetry";
import { sessionStatusSettings } from "./shared/settings";
import { readSessionContextRpc, readSessionTelemetryRpc, resolveSessionStatusRpc } from "./shared/status";
import { readSessionContext } from "./server/context";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(sessionStatusSettings);
  server.handle(resolveSessionStatusRpc, resolveSessionStatus);
  server.handle(readSessionTelemetryRpc, readSessionTelemetry);
  server.handle(readSessionContextRpc, readSessionContext);
  return () => {};
}
