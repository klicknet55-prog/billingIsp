import { Channel, Receiver, RosException } from "node-routeros";

/**
 * Patch node-routeros untuk kompatibilitas RouterOS 7.x:
 * - `!empty` saat query tidak menemukan data
 * - `UNKNOWNREPLY` menjadi error channel yang tertangani
 * - `UNREGISTEREDTAG` saat respons datang setelah channel sudah ditutup
 */
let patched = false;

interface ChannelLike {
  data: unknown[];
  trapped: boolean;
  emit: (event: string, ...args: unknown[]) => boolean;
  close: () => void;
}

interface ReceiverLike {
  tags: Map<string, { name: string; callback: (packet: string[]) => void }>;
  currentPacket: string[];
  cleanUp: () => void;
}

type ChannelPrototype = {
  processPacket: (this: ChannelLike, packet: string[]) => void;
  onUnknown: (this: ChannelLike, reply: string) => void;
};

type ReceiverPrototype = {
  sendTagData: (this: ReceiverLike, currentTag: string) => void;
};

function patchEmptyReply(): void {
  const channelPrototype = Channel.prototype as unknown as ChannelPrototype;
  const original = channelPrototype.processPacket;

  channelPrototype.processPacket = function (packet: string[]) {
    const reply = packet[0];
    if (reply === "!empty") {
      if (!this.trapped) this.emit("done", this.data);
      this.close();
      return;
    }
    return original.call(this, packet);
  };
}

function patchUnknownReply(): void {
  const channelPrototype = Channel.prototype as unknown as ChannelPrototype;

  channelPrototype.onUnknown = function (reply: string) {
    this.emit("trap", new RosException("UNKNOWNREPLY", { reply }));
  };
}

function patchUnregisteredTag(): void {
  const receiverPrototype = Receiver.prototype as unknown as ReceiverPrototype;
  const original = receiverPrototype.sendTagData;

  receiverPrototype.sendTagData = function (currentTag: string) {
    if (!this.tags.get(currentTag)) {
      this.cleanUp();
      return;
    }
    return original.call(this, currentTag);
  };
}

export function ensureLegacyApiEmptyReplyPatch(): void {
  if (patched) return;

  patchEmptyReply();
  patchUnknownReply();
  patchUnregisteredTag();
  patched = true;
}
