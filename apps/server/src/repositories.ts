/** The repositories one server works on, and which of them a service's fixes go to. */
export interface Repositories {
  /** owner/name of every repository, the default one first. */
  readonly all: readonly [string, ...string[]];
  /**
   * The repository of a service, named as its alerts name it: the slug of its Sentry project. A
   * service with no repository of its own goes to the default one.
   */
  of(service: string): string;
}

export function repositories(
  defaultRepository: string,
  byService: ReadonlyMap<string, string> = new Map(),
): Repositories {
  const others = [...new Set(byService.values())].filter((name) => name !== defaultRepository);
  return {
    all: [defaultRepository, ...others],
    of: (service) => byService.get(service) ?? defaultRepository,
  };
}
