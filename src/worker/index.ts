import { DeskIndex } from "./desk-index";
import { RunObject } from "./run-object";

export { DeskIndex, RunObject };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const desk = env.DESK.getByName("desk");
      return desk.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
