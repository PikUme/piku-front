import { useLayoutEffect } from 'react';
import Image from 'next/image';
import type { FixedCharacter } from '@/lib/api/character';
import styles from './SignupCompletion.module.css';
import { characterName } from '@/lib/utils/characterName';

export default function SignupCompletion({ character, requiresLogin }: {
  character?: FixedCharacter;
  requiresLogin: boolean;
}) {
  useLayoutEffect(() => {
    if (window.innerHeight < 520) window.scrollTo(0, 0);
  }, []);

  return (
    <div role="status" className={`${styles.completionContent} flex flex-1 flex-col items-center justify-center text-center`}>
      {character && <div className={`${styles.completionCharacter} relative grid h-[120px] w-[120px] shrink-0 place-items-center`}>
        <div aria-hidden="true" className={styles.ripples}>
          <span className={styles.ripple} />
          <span className={`${styles.ripple} ${styles.secondRipple}`} />
        </div>
        <Image src={character.displayImageUrl} alt={characterName(character)} width={120} height={120} className="relative h-[120px] w-[120px] object-contain" />
      </div>}
      <h1 className="break-words text-2xl font-bold leading-8">가입이 완료됐어요</h1>
      {requiresLogin && <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">다시 로그인해 주세요</p>}
    </div>
  );
}
