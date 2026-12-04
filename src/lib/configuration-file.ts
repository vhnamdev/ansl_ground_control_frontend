import { fromJson, toJson, create } from "@bufbuild/protobuf";
import {
  ConfigurationModulesSchema,
  type ConfigurationModules,
} from "@/gen/orgcs/api/v1/configuration_pb";

/** Portable desired settings only: no credentials, server revision or robot commands. */
export function configurationExport(
  robotId: string,
  modules: ConfigurationModules,
) {
  return {
    format: "ansl.robot-config.v1",
    robotId,
    modules: toJson(ConfigurationModulesSchema, modules),
  };
}
export function configurationImport(text: string, robotId: string) {
  if (new TextEncoder().encode(text).length > 65536)
    throw new Error("Configuration file must be at most 64 KiB.");
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid configuration file.");
  const data = value as Record<string, unknown>;
  if (
    Object.keys(data).some(
      (key) => !["format", "robotId", "modules"].includes(key),
    ) ||
    data.format !== "ansl.robot-config.v1" ||
    data.robotId !== robotId ||
    !data.modules ||
    typeof data.modules !== "object" ||
    Array.isArray(data.modules)
  )
    throw new Error(
      "Configuration file must match the selected robot and format.",
    );
  const modules = fromJson(
    ConfigurationModulesSchema,
    data.modules as Parameters<
      typeof fromJson<typeof ConfigurationModulesSchema>
    >[1],
  );
  if (modules.schemaVersion !== 1)
    throw new Error("Unsupported configuration schema.");
  return create(ConfigurationModulesSchema, modules);
}
