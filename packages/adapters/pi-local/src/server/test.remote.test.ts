import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdapterExecutionTarget } from "@paperclipai/adapter-utils/execution-target";

const {
  ensureAdapterExecutionTargetDirectory,
  ensureAdapterExecutionTargetCommandResolvable,
  maybeRunSandboxInstallCommand,
  runAdapterExecutionTargetProcess,
  describeAdapterExecutionTarget,
  resolveAdapterExecutionTargetCwd,
  prepareAdapterExecutionTargetRuntime,
  restoreWorkspace,
  stagedAgentConfig,
} = vi.hoisted(() => {
  const restoreWorkspace = vi.fn(async () => {});
  return {
    ensureAdapterExecutionTargetDirectory: vi.fn(async () => {}),
    ensureAdapterExecutionTargetCommandResolvable: vi.fn(async () => {}),
    maybeRunSandboxInstallCommand: vi.fn(async () => null),
    runAdapterExecutionTargetProcess: vi.fn(async () => ({
      exitCode: 0,
      signal: null,
      timedOut: false,
      stdout: [
        JSON.stringify({ type: "session", version: 3, id: "session-1", timestamp: new Date().toISOString(), cwd: "/remote/workspace" }),
        JSON.stringify({ type: "agent_start" }),
        JSON.stringify({ type: "turn_start" }),
        JSON.stringify({ type: "turn_end", message: { role: "assistant", content: [{ type: "text", text: "hello" }], usage: { input: 1, output: 1, cacheRead: 0, cost: { total: 0 } } }, toolResults: [] }),
      ].join("\n"),
      stderr: "",
      pid: 123,
      startedAt: new Date().toISOString(),
    })),
    describeAdapterExecutionTarget: vi.fn(() => "Kubernetes"),
    resolveAdapterExecutionTargetCwd: vi.fn((target, configuredCwd, fallbackCwd) => {
      if (typeof configuredCwd === "string" && configuredCwd.trim().length > 0) return configuredCwd;
      if (target && typeof target === "object" && "remoteCwd" in target && typeof target.remoteCwd === "string") return target.remoteCwd;
      return fallbackCwd;
    }),
    prepareAdapterExecutionTargetRuntime: vi.fn(),
    restoreWorkspace,
    stagedAgentConfig: { json: null as string | null },
  };
});

vi.mock("@paperclipai/adapter-utils/execution-target", async () => {
  const actual = await vi.importActual<typeof import("@paperclipai/adapter-utils/execution-target")>(
    "@paperclipai/adapter-utils/execution-target",
  );
  return {
    ...actual,
    ensureAdapterExecutionTargetDirectory,
    ensureAdapterExecutionTargetCommandResolvable,
    maybeRunSandboxInstallCommand,
    runAdapterExecutionTargetProcess,
    describeAdapterExecutionTarget,
    resolveAdapterExecutionTargetCwd,
    prepareAdapterExecutionTargetRuntime,
  };
});

import { testEnvironment } from "./test.js";

describe("pi remote environment diagnostics", () => {
  beforeEach(() => {
    stagedAgentConfig.json = null;
    prepareAdapterExecutionTargetRuntime.mockImplementation(async (input: { assets?: Array<{ key: string; localDir: string }> }) => {
      const agentConfig = input.assets?.find((asset) => asset.key === "agentConfig");
      stagedAgentConfig.json = agentConfig
        ? await fs.readFile(`${agentConfig.localDir}/models.json`, "utf8")
        : null;
      return {
        target: null,
        workspaceRemoteDir: "/remote/workspace/.paperclip-runtime/runs/probe/workspace",
        runtimeRootDir: "/remote/workspace/.paperclip-runtime/runs/probe/workspace/.paperclip-runtime/pi",
        assetDirs: {
          agentConfig: "/remote/workspace/.paperclip-runtime/runs/probe/workspace/.paperclip-runtime/pi/agentConfig",
        },
        restoreWorkspace,
      };
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("stages PAPERCLIP_PI_PROVIDERS for a remote hello probe", async () => {
    const target: AdapterExecutionTarget = {
      kind: "remote",
      transport: "sandbox",
      providerKey: "kubernetes",
      remoteCwd: "/remote/workspace",
      runner: {
        execute: async () => ({ exitCode: 0, signal: null, timedOut: false, stdout: "", stderr: "", pid: null, startedAt: new Date().toISOString() }),
      },
    };
    const providers = {
      litellm: {
        baseUrl: "http://litellm.litellm.svc.cluster.local:4000/v1",
        api: "openai-completions",
        apiKey: "{env:LITELLM_API_KEY}",
        models: [{ id: "my-model" }],
      },
    };
    // Deployment-level provider definitions live in the control-plane process;
    // the gateway key is supplied through the agent's environment variables.
    vi.stubEnv("PAPERCLIP_PI_PROVIDERS", JSON.stringify(providers));

    const result = await testEnvironment({
      companyId: "company-1",
      adapterType: "pi_local",
      config: {
        command: "pi",
        model: "litellm/my-model",
        env: {
          LITELLM_API_KEY: "fixture-litellm-key",
        },
      },
      executionTarget: target,
      environmentName: "kubernetes",
    });

    expect(result.status).toBe("pass");
    expect(stagedAgentConfig.json).not.toBeNull();
    expect(JSON.parse(stagedAgentConfig.json!)).toEqual({
      providers: {
        litellm: { ...providers.litellm, apiKey: "fixture-litellm-key" },
      },
    });
    expect(prepareAdapterExecutionTargetRuntime).toHaveBeenCalledWith(expect.objectContaining({
      adapterKey: "pi",
      workspaceRemoteDir: "/remote/workspace",
      assets: [expect.objectContaining({ key: "agentConfig" })],
    }));
    const call = runAdapterExecutionTargetProcess.mock.calls[0] as unknown as [
      string,
      AdapterExecutionTarget,
      string,
      string[],
      { cwd: string; env: Record<string, string> },
    ];
    expect(call[1]).toMatchObject({ remoteCwd: "/remote/workspace/.paperclip-runtime/runs/probe/workspace" });
    expect(call[4].env.PI_CODING_AGENT_DIR).toBe("/remote/workspace/.paperclip-runtime/runs/probe/workspace/.paperclip-runtime/pi/agentConfig");
    expect(restoreWorkspace).toHaveBeenCalledOnce();
  });
});
