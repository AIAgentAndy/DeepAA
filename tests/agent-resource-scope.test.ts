import {expect, test} from "vitest";
import {resourceChanges} from "../src/lib/agent-resource-scope";
import {applyBindings, bindingDraft} from "../src/lib/agent-bindings";
import {directoryEntry} from "../src/lib/agent-directory";
import {fixture} from "./helpers/agent-binding-fixture";

test("模型和密钥适用与卡片使用同一默认值，移除最后一项只解除该身份", () => {
  const {target, config, keys} = fixture();
  const a = bindingDraft(directoryEntry(config, "helpdesk")!, target, config, keys);
  applyBindings(config, {bindings: [a]}, keys);
  /** 将单个资源的选择变更转换成正式绑定命令，检查移除和默认值切换。 */
  const changes = (resource: {model: string} | {key: string}, enable: boolean) =>
    resourceChanges(config, target, keys, resource, enable ? [] : ["helpdesk"], enable ? ["helpdesk"] : []);
  applyBindings(config, {bindings: changes({model: "beta"}, true)}, keys);
  applyBindings(config, {bindings: changes({key: "b2"}, true)}, keys);
  const next = changes({model: "alpha"}, false);
  expect(next[0].defaultModel).toBe("beta");
  applyBindings(config, {bindings: next}, keys);
  expect(target.development?.defaultCredentials?.helpdesk).toBe("b1");
  applyBindings(config, {bindings: changes({key: "b1"}, false)}, keys);
  expect(target.development?.defaultCredentials?.helpdesk).toBe("b2");
  const last = changes({key: "b2"}, false);
  expect(last[0].remove).toBe(true);
  applyBindings(config, {bindings: last}, keys);
  expect(config.agentConnections.helpdesk).toBeUndefined();
  expect(keys[0].agentScope).toEqual(["codex"]);
});
