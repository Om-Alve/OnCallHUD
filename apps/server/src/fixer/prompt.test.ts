import { describe, expect, it } from "vitest";
import { loadFixtureAlert } from "../sentry";
import { diagnoseMessage, type RepoContext } from "./prompt";

type Runbook = Parameters<typeof diagnoseMessage>[0]["runbook"];

function message(context: Partial<RepoContext>, runbook?: Runbook): string {
  return diagnoseMessage({
    alert: loadFixtureAlert(),
    crash: { path: "src/big.ts", line: 900 },
    repoPathOf: () => undefined,
    context: {
      files: ["src/big.ts"],
      gitLog: "",
      latestCrashCommitDiff: undefined,
      crashBlame: undefined,
      shownFiles: [],
      testFiles: [],
      ...context,
    },
    runbook,
    rules: "",
  });
}

describe("diagnoseMessage on a large repository", () => {
  it("shows a long file around the crash line, with its real line numbers", () => {
    const content = Array.from({ length: 2000 }, (_, index) => `line ${index + 1}`).join("\n");
    const prompt = message({ shownFiles: [{ path: "src/big.ts", content, focusLine: 900 }] });
    expect(prompt).toContain('path="src/big.ts" lines="750-1050 of 2000"');
    expect(prompt).toContain("\n 750| line 750\n");
    expect(prompt).toContain("\n1050| line 1050\n</file>");
    expect(prompt).not.toContain("line 749");
    expect(prompt).not.toContain("line 1051");
  });

  it("shows the directories of a repository with many files, and counts its test files", () => {
    const files = [
      "README.md",
      ...Array.from({ length: 200 }, (_, index) => `src/api/handler${index}.ts`),
      ...Array.from({ length: 150 }, (_, index) => `src/api/handler${index}.test.ts`),
      "src/main.ts",
    ];
    const prompt = message({ files, testFiles: files.filter((file) => file.endsWith(".test.ts")) });
    expect(prompt).toContain(
      "<repo_files>\n352 files, shown as directories with their file counts. list_files lists a directory.\nREADME.md\nsrc/api/ (350 files)\nsrc/ (1 file)\n</repo_files>",
    );
    expect(prompt).toContain(
      "Test files: 150 of them; find the one that fits with list_files or grep.",
    );
  });
});

describe("diagnoseMessage with a runbook", () => {
  it("gives the agent the runbook's steps and what it says about the service", () => {
    const prompt = message(
      {},
      { title: "Checkout Crash Triage", about: "It prices carts.", steps: ["Read the trace."] },
    );
    expect(prompt).toContain(
      'Matched runbook "Checkout Crash Triage":\nAbout the service: It prices carts.\n1. Read the trace.\n\n',
    );
  });
});
