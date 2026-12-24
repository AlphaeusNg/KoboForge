import { execFileSync } from "node:child_process";
import { defineConfig } from "@playwright/test";

function parsePort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function findFreePort() {
  const script = `
    const net = require("node:net");
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      process.stdout.write(String(server.address().port));
      server.close();
    });
  `;
  const output = execFileSync(process.execPath, ["-e", script], { encoding: "utf8" });
  const port = parsePort(output);
  if (port === null) throw new Error("Invalid port returned by test server probe");
  return port;
}

const port = parsePort(process.env.KOBOFORGE_TEST_PORT) ?? findFreePort();
process.env.KOBOFORGE_TEST_PORT = String(port);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tools/browser",
  fullyParallel: false,
  workers: 1,
  timeout: 20_000,
  expect: {
    timeout: 8_000,
  },
  reporter: [["line"]],
  use: {
    baseURL,
    browserName: "chromium",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `python3 -m http.server ${port} --bind 127.0.0.1`,
    url: `${baseURL}/`,
    reuseExistingServer: false,
    timeout: 15_000,
  },
});
