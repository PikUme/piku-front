import { useQuery } from '@tanstack/react-query';
import { getFixedCharacters } from './character';

export function useSignupCharacters(enabled = true) {
  return useQuery({
    queryKey: ['signup', 'fixed-characters'],
    queryFn: async () => {
      const characters = await getFixedCharacters();
      if (!Array.isArray(characters) || !characters.length) throw new Error('캐릭터 목록을 확인할 수 없습니다.');
      return characters;
    },
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
}
