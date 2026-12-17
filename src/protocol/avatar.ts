import { portraitAt } from "./home.ts";
import type { Avatar } from "./home.ts";

const hash = (text: string) => {
  let value = 2_166_136_261;

  for (const character of text) {
    value = Math.imul(value ^ (character.codePointAt(0) ?? 0), 16_777_619) >>> 0;
  }

  return value;
};

export const avatarOf = (id: string, avatar?: typeof Avatar.Type | null) => {
  const portrait = avatar ?? portraitAt(hash(id));

  return {
    portrait,
    src: `/avatars/captain-${portrait}.png`,
  };
};
