import type { HvigorPlugin } from '@ohos/hvigor';
import { appTasks, OhosPluginId } from '@ohos/hvigor-ohos-plugin';
import type { OhosAppContext } from '@ohos/hvigor-ohos-plugin';
import { loadLocalSigningConfig } from './hvigor/local-signing';

const localSigningPlugin: HvigorPlugin = {
  pluginId: 'arkdo-local-signing',
  apply(node) {
    node.afterNodeEvaluate(evaluatedNode => {
      const context = evaluatedNode.getContext(OhosPluginId.OHOS_APP_PLUGIN) as OhosAppContext | undefined;
      if (!context) {
        throw new Error('OHOS app context is unavailable for local signing configuration.');
      }
      context.setBuildProfileOpt(loadLocalSigningConfig(evaluatedNode.getNodePath(), context.getBuildProfileOpt()));
    });
  }
};

export default {
  system: appTasks, /* Built-in plugin of Hvigor. It cannot be modified. */
  plugins: [localSigningPlugin]
}
