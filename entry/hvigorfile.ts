import { copyFileSync, readFileSync } from 'fs';
import { join } from 'path';
import type { HvigorPlugin } from '@ohos/hvigor';
import { hapTasks, OhosPluginId } from '@ohos/hvigor-ohos-plugin';
import type { OhosHapContext } from '@ohos/hvigor-ohos-plugin';

// SDK 26 的 restool 会把分层图标降到 512px，甚至把不透明背景的 alpha 改成 254。
// 只在封包前还原两张 PNG，不改资源索引、编译缓存、启动图或签名后的产物。
const launcherLayers: HvigorPlugin = {
  pluginId: 'preserve-launcher-layers',
  apply(node) {
    node.afterNodeEvaluate(module => {
      const context = module.getContext(OhosPluginId.OHOS_HAP_PLUGIN) as OhosHapContext;
      context.targets(target => {
        const name = target.getTargetName();
        if (name !== 'default') {
          return;
        }
        module.registerTask({
          name: `${name}@PreserveLauncherLayers`,
          dependencies: [`${name}@CompileResource`],
          postDependencies: [`${name}@ProcessCompiledResources`, `${name}@PackageHap`],
          run() {
            const source = join(module.getNodePath(), '..', 'AppScope', 'resources', 'base', 'media');
            const output = join(target.getModulePathDetails().getIntermediatesRes(), 'resources', 'base', 'media');
            for (const file of ['background.png', 'foreground.png']) {
              const from = join(source, file);
              const to = join(output, file);
              if (!readFileSync(from).equals(readFileSync(to))) {
                copyFileSync(from, to);
              }
            }
          }
        });
      });
    });
  }
};

export default {
  system: hapTasks, /* Built-in plugin of Hvigor. It cannot be modified. */
  plugins: [launcherLayers]
}
