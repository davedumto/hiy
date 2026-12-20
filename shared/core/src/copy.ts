/**
 * The words on screen come from shared/copy/en.json, the same file the Mac app reads (D-051). A missing key or an
 * unfilled placeholder throws, so a typo shows up in a test, not on a person's screen.
 */
export type CopyDictionary = Readonly<Record<string, string>>;

export function makeCopy(dictionary: CopyDictionary): (key: string, values?: Readonly<Record<string, string | number>>) => string {
  return (key, values = {}) => {
    const template = dictionary[key];
    if (template === undefined) throw new Error(`unknown copy key ${key}`);
    return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (_, name: string) => {
      const value = values[name];
      if (value === undefined) throw new Error(`copy key ${key} needs a value for {${name}}`);
      return String(value);
    });
  };
}

/** The placeholder names a template uses, in order. */
export function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((m) => m[1]!);
}
