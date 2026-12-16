import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolveSessionStatus } from "./server/status";
import { readSessionTelemetry } from "./server/telemetry";
import { sessionStatusSettings } from "./shared/settings";
import { readSessionTelemetryRpc, resolveSessionStatusRpc } from "./shared/status";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(sessionStatusSettings);
  server.handle(resolveSessionStatusRpc, resolveSessionStatus);
  server.handle(readSessionTelemetryRpc, readSessionTelemetry);
  return () => {};
}
