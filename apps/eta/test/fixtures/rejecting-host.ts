/** A process that keeps its log as the host does, and has a rejection nobody handles. */
import process from "node:process";
import { captureConsole } from "../../src/diagnostics/console";
import { openDiagnostics } from "../../src/diagnostics/store";

captureConsole(openDiagnostics(process.argv[2]!));
// Were the rejection swallowed, the process would go on and end well.
setTimeout(() => process.exit(0), 5000);
void Promise.reject(
  new Error("nobody waited", { cause: new Error("the real reason") }),
);
