import assert from "node:assert/strict";
import test from "node:test";
import { Channel } from "node-routeros";
import { isMikrotikEmptyReplyError } from "./errors";
import { ensureLegacyApiEmptyReplyPatch } from "./legacy-patch";

test("unknown RouterOS replies reject the channel request without escaping the socket callback", async () => {
  ensureLegacyApiEmptyReplyPatch();

  let stopped = false;
  const connector = {
    read() {},
    write() {},
    stopRead() {
      stopped = true;
    },
  } as unknown as ConstructorParameters<typeof Channel>[0];
  const channel = new Channel(connector);
  const pending = channel.write([], false, true);
  const rejected = assert.rejects(pending, /Tried to process unknown reply/);
  const processPacket = (channel as unknown as {
    processPacket: (packet: string[]) => void;
  }).processPacket.bind(channel);

  assert.doesNotThrow(() => processPacket(["!future-reply"]));
  await rejected;
  assert.equal(
    isMikrotikEmptyReplyError(new Error("Tried to process unknown reply: !future-reply")),
    false
  );
  assert.equal(stopped, true);
});

test("empty RouterOS replies resolve as an empty result", async () => {
  ensureLegacyApiEmptyReplyPatch();

  const connector = {
    read() {},
    write() {},
    stopRead() {},
  } as unknown as ConstructorParameters<typeof Channel>[0];
  const channel = new Channel(connector);
  const pending = channel.write([], false, true);
  const processPacket = (channel as unknown as {
    processPacket: (packet: string[]) => void;
  }).processPacket.bind(channel);

  assert.doesNotThrow(() => processPacket(["!empty"]));
  assert.deepEqual(await pending, []);
});
