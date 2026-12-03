export type CompactMetadataLike = {
  trigger?: unknown;
  preTokens?: unknown;
  preservedSegment?: {
    headUuid?: unknown;
    anchorUuid?: unknown;
    tailUuid?: unknown;
  };
  [key: string]: unknown;
};

export type SDKCompactMetadataLike = {
  trigger?: unknown;
  pre_tokens?: unknown;
  preserved_segment?: {
    head_uuid?: unknown;
    anchor_uuid?: unknown;
    tail_uuid?: unknown;
  };
  [key: string]: unknown;
};

export function toSDKCompactMetadata(
  meta: CompactMetadataLike,
): SDKCompactMetadataLike {
  const segment = meta.preservedSegment;
  return {
    trigger: meta.trigger,
    pre_tokens: meta.preTokens,
    ...(segment && {
      preserved_segment: {
        head_uuid: segment.headUuid,
        anchor_uuid: segment.anchorUuid,
        tail_uuid: segment.tailUuid,
      },
    }),
  };
}

export function fromSDKCompactMetadata(
  meta: SDKCompactMetadataLike,
): CompactMetadataLike {
  const segment = meta.preserved_segment;
  return {
    trigger: meta.trigger,
    preTokens: meta.pre_tokens,
    ...(segment && {
      preservedSegment: {
        headUuid: segment.head_uuid,
        anchorUuid: segment.anchor_uuid,
        tailUuid: segment.tail_uuid,
      },
    }),
  };
}
