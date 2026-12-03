import type { LanguageModelV4 } from "@ai-sdk/provider";
import { createGenplatModel } from "./genplat.js";
import { readModelSelection, stripClientContext, type ModelSelection } from "./selection.js";
import { createAgyAcpModel, type AgyAcpModel, type AgyAcpModelOptions } from "../agy-acp/index.js";

export interface RouterModelOptions {
  /** Default Antigravity model slug and ACP process settings. */
  readonly agy: AgyAcpModelOptions;
  /** Provider used when a turn carries no selection (defaults to Antigravity). */
  readonly defaultSelection?: ModelSelection;
}

export interface RouterModel extends LanguageModelV4 {
  /** Terminate every underlying Antigravity process. */
  close(): Promise<void>;
}

/**
 * An AI SDK `LanguageModelV4` that picks a provider per turn from the model the
 * client selected in `clientContext`. Antigravity is the default; selecting a
 * `genplat` model routes to the GenPlat OpenAI-compatible gateway instead.
 */
export function createRouterModel(options: RouterModelOptions): RouterModel {
  const agyModels = new Map<string, AgyAcpModel>();
  const genplatModels = new Map<string, LanguageModelV4>();

  function agyFor(modelId: string): AgyAcpModel {
    let model = agyModels.get(modelId);
    if (!model) {
      model = createAgyAcpModel({ ...options.agy, modelId });
      agyModels.set(modelId, model);
    }
    return model;
  }

  function genplatFor(modelId: string): LanguageModelV4 {
    let model = genplatModels.get(modelId);
    if (!model) {
      model = createGenplatModel(modelId);
      genplatModels.set(modelId, model);
    }
    return model;
  }

  function delegate(selection: ModelSelection | undefined): LanguageModelV4 {
    const chosen = selection ?? options.defaultSelection;
    if (chosen?.provider === "genplat") return genplatFor(chosen.model);
    if (chosen?.provider === "agy" && chosen.model.length > 0) return agyFor(chosen.model);
    return agyFor(options.agy.modelId);
  }

  return {
    specificationVersion: "v4",
    provider: "eve-models",
    modelId: "router",
    supportedUrls: {},
    doGenerate(call) {
      return delegate(readModelSelection(call.prompt)).doGenerate({
        ...call,
        prompt: stripClientContext(call.prompt),
      });
    },
    doStream(call) {
      return delegate(readModelSelection(call.prompt)).doStream({
        ...call,
        prompt: stripClientContext(call.prompt),
      });
    },
    async close() {
      await Promise.all([...agyModels.values()].map((model) => model.close()));
    },
  };
}
