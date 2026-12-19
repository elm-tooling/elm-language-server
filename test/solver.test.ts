import { IPackage } from "../src/compiler/elmPackageCache.js";
import {
  IConstraint,
  IVersion,
  parseConstraint,
  solveDependencies,
} from "../src/compiler/utils/elmUtils.js";

describe("module resolution solver", () => {
  function v(
    major: number,
    minor: number,
    patch: number,
    preReleaseFields?: string[],
  ): IVersion {
    return {
      major,
      minor,
      patch,
      string: preReleaseFields
        ? `${major}.${minor}.${patch}-${preReleaseFields.join(".")}`
        : `${major}.${minor}.${patch}`,
    };
  }

  const c = parseConstraint;

  const packageCache = {
    get: (packageName: string): IPackage[] => {
      switch (packageName) {
        case "B":
          return [
            {
              version: v(1, 0, 0),
              dependencies: new Map(),
            },
            {
              version: v(1, 0, 1),
              dependencies: new Map(),
            },
            {
              version: v(1, 0, 2),
              dependencies: new Map(),
            },
            {
              version: v(1, 0, 3),
              dependencies: new Map(),
            },
          ];

        case "C":
          return [
            {
              version: v(1, 0, 0),
              dependencies: new Map([["B", c("1.0.1 <= v < 1.0.3")]]),
            },
          ];

        case "D":
          return [
            {
              version: v(1, 0, 0),
              dependencies: new Map([
                ["B", c("1.0.1 <= v < 1.0.2")],
                ["C", c("1.0.0 <= v < 2.0.0")],
              ]),
            },
          ];
      }

      return [];
    },
  };

  async function test(
    deps: [string, IConstraint][],
    expected: [string, IVersion][] | undefined,
    cache = packageCache,
  ) {
    expect(
      await solveDependencies(
        {
          getVersions: (pacakgeName) =>
            Promise.resolve(cache.get(pacakgeName).map((p) => p.version)),
          getDependencies: (packageName, version) =>
            Promise.resolve(
              cache
                .get(packageName)
                .find((p) => p.version.string === version.string)
                ?.dependencies ?? new Map(),
            ),
          loadAllPackageModules: () => {
            return Promise.resolve();
          },
        },
        new Map(deps),
      ),
    ).toEqual(expected ? new Map(expected) : undefined);
  }

  it("handles empty input", () => {
    return test([], []);
  });

  it("resolves matching exact root and transitive constraints", () => {
    const exact = c("1.0.0 <= v <= 1.0.0");
    const version = v(1, 0, 0);
    return test(
      [
        ["B", exact],
        ["Z", exact],
      ],
      [
        ["B", version],
        ["Z", version],
      ],
      {
        get: (name) => [
          {
            version,
            dependencies: new Map(name === "B" ? [["Z", exact]] : []),
          },
        ],
      },
    );
  });

  it("trivial resolve", () => {
    return test(
      [["C", c("1.0.0 <= v < 2.0.0")]],
      [
        ["B", v(1, 0, 2)],
        ["C", v(1, 0, 0)],
      ],
    );
  });

  it("picks highest available version", () => {
    return test([["B", c("1.0.0 <= v < 2.0.0")]], [["B", v(1, 0, 3)]]);
  });

  it("resolve mutual constraints", () => {
    return test(
      [
        ["B", c("1.0.0 <= v < 1.0.4")],
        ["C", c("1.0.0 <= v < 2.0.0")],
      ],
      [
        ["B", v(1, 0, 2)],
        ["C", v(1, 0, 0)],
      ],
    );
  });

  it("resolve mutual constraints - multiple levels", () => {
    return test(
      [
        ["B", c("1.0.0 <= v < 1.0.4")],
        ["C", c("1.0.0 <= v < 2.0.0")],
        ["D", c("1.0.0 <= v < 2.0.0")],
      ],
      [
        ["B", v(1, 0, 1)],
        ["C", v(1, 0, 0)],
        ["D", v(1, 0, 0)],
      ],
    );
  });

  it("resolve extended constraints can be merged", () => {
    return test(
      [
        ["A", c("1.0.0 <= v < 2.0.0")],
        ["B", c("1.0.0 <= v < 2.1.0")],
      ],
      [
        ["A", v(1, 0, 0)],
        ["B", v(2, 0, 0)],
      ],
      {
        get: (packageName: string): IPackage[] => {
          switch (packageName) {
            case "A":
              return [
                {
                  version: v(1, 0, 0),
                  dependencies: new Map([["B", c("1.0.0 <= v < 3.0.0")]]),
                },
              ];

            case "B":
              return [
                { version: v(1, 0, 0), dependencies: new Map() },
                { version: v(2, 0, 0), dependencies: new Map() },
                { version: v(2, 1, 0), dependencies: new Map() },
              ];
          }

          return [];
        },
      },
    );
  });

  it("resolve extended constraints cannot be merged - conflict on B", () => {
    return test(
      [
        ["A", c("1.0.0 <= v < 2.0.0")],
        ["B", c("1.0.0 <= v < 2.0.0")],
      ],
      undefined,
      {
        get: (packageName: string): IPackage[] => {
          switch (packageName) {
            case "A":
              return [
                {
                  version: v(1, 0, 0),
                  dependencies: new Map([["B", c("2.0.0 <= v < 3.0.0")]]),
                },
              ];

            case "B":
              return [
                { version: v(1, 0, 0), dependencies: new Map() },
                { version: v(2, 0, 0), dependencies: new Map() },
              ];
          }

          return [];
        },
      },
    );
  });

  it("no solution because version constraint is lower than lowest version in package cache", () => {
    return test([["C", c("0.0.0 <= v < 1.0.0")]], undefined);
  });

  it("no solution because version constraint is higher than max version in package cache", () => {
    return test([["C", c("9.0.0 <= v < 10.0.0")]], undefined);
  });

  it("no solution because mutual constraints conflict with each other", () => {
    return test(
      [
        ["B", c("1.0.3 <= v < 1.0.4")],
        ["C", c("1.0.0 <= v < 2.0.0")],
      ],
      undefined,
    );
  });
});
