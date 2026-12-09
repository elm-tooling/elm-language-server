import { isDeepStrictEqual } from "node:util";
import {
  type Observation,
  oracleProperty,
  pass,
  violation,
} from "@tanstack/oracles";
import {
  type IConstraint,
  parseConstraint,
  parseVersion,
  solveDependencies,
} from "../src/compiler/utils/elmUtils.js";

type Range = readonly [
  minPatch: number,
  lower: "<" | "<=",
  upper: "<" | "<=",
  maxPatch: number,
];
type Dependencies = Record<string, Range>;
type Solution = Record<string, string>;
type DependenciesByPatch = Dependencies[];
interface IRegistry {
  name: string;
  roots: Dependencies;
  packages: Record<string, DependenciesByPatch>;
}

const allFixturePatches: Range = [0, "<=", "<", 3];
const ranges = {
  all: allFixturePatches,
  exactZero: [0, "<=", "<=", 0],
  betweenZeroAndTwo: [0, "<", "<", 2],
  belowOne: [0, "<=", "<", 1],
  throughOne: [0, "<=", "<=", 1],
  oneThroughTwo: [1, "<=", "<=", 2],
  aboveOneThroughTwo: [1, "<", "<=", 2],
} satisfies Record<string, Range>;

function registries(): IRegistry[] {
  const cases: IRegistry[] = [
    {
      name: "only transitive bound",
      roots: { B: allFixturePatches },
      packages: { B: [{ Z: ranges.exactZero }], Z: [{}] },
    },
    {
      name: "only root bound",
      roots: { B: allFixturePatches, Z: ranges.exactZero },
      packages: { B: [{}], Z: [{}] },
    },
    { name: "empty roots", roots: {}, packages: { Z: [{}] } },
  ];
  for (const [leftName, left] of Object.entries(ranges)) {
    for (const [rightName, right] of Object.entries(ranges)) {
      const bounds = `${leftName}/${rightName}`;
      for (const [order, leaf] of Object.entries({
        "leaf first": "A",
        "leaf last": "Z",
      })) {
        const packages = { [leaf]: [{}, {}, {}] };
        cases.push(
          {
            name: `diamond ${order} ${bounds}`,
            roots: { B: allFixturePatches, C: allFixturePatches },
            packages: {
              ...packages,
              B: [{ [leaf]: left }],
              C: [{ [leaf]: right }],
            },
          },
          {
            name: `fallback without private dependency ${order} ${bounds}`,
            roots: { B: allFixturePatches, [leaf]: right },
            packages: {
              ...packages,
              B: [{}, { D: allFixturePatches, [leaf]: left }],
              D: [{}],
            },
          },
        );
      }
      cases.push({
        name: `shared boundary ${bounds}`,
        roots: { B: allFixturePatches, Z: right },
        packages: { B: [{ Z: left }], Z: [{}] },
      });
    }
  }
  return cases;
}

function reachableSolution(
  { packages, roots }: IRegistry,
  versions: Record<string, number>,
): Solution | undefined {
  const reachable: Solution = {};
  const pending = Object.entries(roots);
  for (const [name, [lo, lower, upper, hi]] of pending) {
    const patch = versions[name];
    if (
      !(lower === "<" ? lo < patch : lo <= patch) ||
      !(upper === "<" ? patch < hi : patch <= hi)
    )
      return;
    if (!(name in reachable)) {
      reachable[name] = `1.0.${patch}`;
      pending.push(...Object.entries(packages[name][patch]));
    }
  }
  return reachable;
}

function solutions(registry: IRegistry): Solution[] {
  const { packages } = registry;
  const names = Object.keys(packages);
  const versions: Record<string, number> = {};
  const allowed: Solution[] = [];

  function enumerate(index: number): void {
    if (index < names.length) {
      const name = names[index];
      for (const patch of packages[name].keys()) {
        versions[name] = patch;
        enumerate(index + 1);
      }
      return;
    }

    const reachable = reachableSolution(registry, versions);
    if (reachable) allowed.push(reachable);
  }
  enumerate(0);
  return allowed;
}

function constraints(deps: Dependencies): Map<string, IConstraint> {
  return new Map(
    Object.entries(deps).map(
      ([name, [lo, lower, upper, hi]]) =>
        [
          name,
          parseConstraint(`1.0.${lo} ${lower} v ${upper} 1.0.${hi}`),
        ] as const,
    ),
  );
}

oracleProperty({
  id: "elm-dependency-solution",
  owns: ["src/compiler/utils/elmUtils.ts#solveDependencies"],
  law: {
    statement: "Return a valid reachable assignment exactly when one exists.",
    authority: "The root and selected releases' dependency ranges.",
    limits:
      "Finite acyclic registries of 1.0.x releases; no preference among valid assignments.",
  },
  histories: registries(),
  label: (registry) => registry.name,
  model: solutions,
  async driver({ packages, roots }, observe) {
    const result = await solveDependencies(
      {
        getVersions: (name) =>
          Promise.resolve(
            packages[name].map((_, i) => parseVersion(`1.0.${i}`)),
          ),
        getDependencies: (name, version) =>
          Promise.resolve(constraints(packages[name][version.patch])),
        loadAllPackageModules: () => Promise.resolve(),
      },
      constraints(roots),
    );
    observe(
      "solution",
      result
        ? Object.fromEntries([...result].map(([name, v]) => [name, v.string]))
        : null,
    );
  },
  check(_registry, trace, allowed) {
    const actual = trace.find((o) => o.checkpoint === "solution");
    if (
      actual &&
      (actual.value === null
        ? !allowed.length
        : allowed.some((solution) => isDeepStrictEqual(actual.value, solution)))
    )
      return pass;
    return violation(
      "solution",
      "Result is outside the exhaustive solution set",
      "reachable assignment",
      { actual: actual?.value, expected: allowed },
    );
  },
  calibrations: [
    {
      name: "drop the required shared leaf",
      history: { enumerated: "diamond leaf last all/all" },
      law: "reachable assignment",
      corrupt: (): Observation[] => [
        { checkpoint: "solution", value: { B: "1.0.0", C: "1.0.0" } },
      ],
    },
  ],
});
