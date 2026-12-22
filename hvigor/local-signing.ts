import { existsSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';
import type { OhosAppContext } from '@ohos/hvigor-ohos-plugin';

type BuildProfile = ReturnType<OhosAppContext['getBuildProfileOpt']>;
type SigningConfig = NonNullable<BuildProfile['app']['signingConfigs']>[number];

function record(value: unknown, allowed: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error('Unexpected configuration fields');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, allowEmpty: boolean = false): string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim().length === 0)) {
    throw new Error('Invalid configuration string');
  }
  return value;
}

function materialFile(projectRoot: string, value: unknown): string {
  const file = resolve(projectRoot, text(value));
  if (!statSync(file).isFile()) {
    throw new Error('Missing signing material');
  }
  return file;
}

function signingConfig(projectRoot: string, value: unknown): SigningConfig {
  const entry = record(value, ['name', 'type', 'material']);
  const material = record(entry.material,
    ['certpath', 'profile', 'storeFile', 'keyAlias', 'keyPassword', 'storePassword', 'signAlg']);
  return {
    name: text(entry.name),
    ...(entry.type === undefined ? {} : { type: text(entry.type) }),
    material: {
      certpath: materialFile(projectRoot, material.certpath),
      profile: materialFile(projectRoot, material.profile),
      storeFile: materialFile(projectRoot, material.storeFile),
      keyAlias: text(material.keyAlias),
      keyPassword: text(material.keyPassword, true),
      storePassword: text(material.storePassword, true),
      signAlg: text(material.signAlg)
    }
  };
}

/** Load only signing fields. Never log local file contents, parser errors or private paths. */
export function loadLocalSigningConfig(projectRoot: string, profile: BuildProfile): BuildProfile {
  const localPath = join(projectRoot, 'signing-config.local.json');
  if (!existsSync(localPath)) {
    return profile;
  }
  try {
    const local = record(JSON.parse(readFileSync(localPath, 'utf8')), ['signingConfigs', 'products']);
    if (!Array.isArray(local.signingConfigs) || local.signingConfigs.length === 0 ||
      !Array.isArray(local.products) || local.products.length === 0) {
      throw new Error('Missing signing definitions or product mappings');
    }
    const configs = local.signingConfigs.map(value => signingConfig(projectRoot, value));
    const names = new Set(configs.map(config => config.name));
    if (names.size !== configs.length) {
      throw new Error('Duplicate signing definitions');
    }
    const products = profile.app.products ?? [];
    const mappings = new Map<string, string>();
    for (const raw of local.products) {
      const mapping = record(raw, ['name', 'signingConfig']);
      const name = text(mapping.name);
      const signing = text(mapping.signingConfig);
      if (mappings.has(name) || !products.some(product => product.name === name) || !names.has(signing)) {
        throw new Error('Invalid product signing mapping');
      }
      mappings.set(name, signing);
    }
    // Build a new profile only after all validation succeeds; failed input cannot leave
    // a partially signed configuration or override unrelated product/SDK settings.
    return {
      ...profile,
      app: {
        ...profile.app,
        signingConfigs: configs,
        products: products.map(product => mappings.has(product.name)
          ? { ...product, signingConfig: mappings.get(product.name) }
          : product)
      }
    };
  } catch {
    // A JSON parse/IO exception can contain credentials or personal absolute paths.
    // Deliberately omit its message, stack and cause.
    throw new Error('Invalid local signing configuration. Check signing-config.local.json against signing-config.example.json; sensitive details are not logged.');
  }
}
