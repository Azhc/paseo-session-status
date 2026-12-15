import type { PluginServerContext } from "@getpaseo/plugin/server";
import { resolveSessionStatus } from "./server/status";
import { resolveSessionStatusRpc } from "./shared/status";

export default function contribute(server: PluginServerContext) {
  server.handle(resolveSessionStatusRpc, resolveSessionStatus);
  return () => {};
}
