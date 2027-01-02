import type { FixedCharacter } from '@/lib/api/character';

const characterNames: Record<string, string> = {
  base_image_1: '여우', base_image_2: '연필', base_image_3: '빵', base_image_4: '고양이',
  fox: '여우', pencil: '연필', bread: '빵', cat: '고양이', bear: '곰', rabbit: '토끼',
};

export function characterName(character: FixedCharacter) {
  const file = character.displayImageUrl?.split(/[?#]/)[0].split('/').pop()?.replace(/\.(png|webp)$/i, '') || '';
  return characterNames[file.toLowerCase()] || characterNames[character.type.toLowerCase()] || `캐릭터 ${character.id}`;
}
