import type { PluginServerContext } from "@getpaseo/plugin/server";
import { followQueues } from "./server/queue";
import { AnnotationStore } from "./server/store";
import { listAnnotations, removeAnnotations, saveAnnotations } from "./shared/annotations";

export default function contribute(server: PluginServerContext) {
  const store = new AnnotationStore();
  const queues = followQueues(server.paseo, store);
  server.handle(listAnnotations, async () => ({ annotations: await store.all() }));
  server.handle(saveAnnotations, async ({ annotations }) => {
    await store.save(annotations);
    if (annotations.some((annotation) => annotation.queuedAs)) queues.check();
    return {};
  });
  server.handle(removeAnnotations, async ({ ids }) => {
    await store.remove(ids);
    return {};
  });
  return () => queues.dispose();
}
