'use client';

import React, { useState, useEffect } from 'react';
import { getFixedCharacters, FixedCharacter } from '@/lib/api/character';
import Image from 'next/image';
import { characterName } from '@/lib/utils/characterName';

interface CharacterSelectionProps {
    handleChange: (input: string) => (e: { target: { value: string } }) => void;
    values: {
        character: string;
    };
    disabled?: boolean;
    onCharacterSelected?: (character: FixedCharacter) => void;
    characters?: FixedCharacter[];
}

const CharacterSelection = ({ handleChange, values, disabled = false, onCharacterSelected, characters: suppliedCharacters }: CharacterSelectionProps) => {
  const [loadedCharacters, setCharacters] = useState<FixedCharacter[]>([]);
  const characters = suppliedCharacters ?? loadedCharacters;
  const selected = values.character;

  useEffect(() => {
    if (suppliedCharacters) return;
    const fetchCharacters = async () => {
      try {
        const data = await getFixedCharacters();
        if (data && Array.isArray(data)) {
          setCharacters(data);
        }
      } catch (error) {
        console.error('Failed to fetch characters:', error);
      }
    };
    fetchCharacters();
  }, [suppliedCharacters]);

  const handleSelect = (characterId: number) => {
    if (disabled) return;
    const idAsString = String(characterId);
    handleChange('character')({ target: { value: idAsString } });
    const character = characters.find(item => item.id === characterId);
    if (character) onCharacterSelected?.(character);
  }

  return (
    <>
      <div className="text-center mb-8">
        <h3 className="text-xl font-bold dark:text-white">캐릭터 선택</h3>
        <p className="text-gray-600 dark:text-gray-400">선택하신 캐릭터로 일기의 이미지가 생성됩니다</p>
      </div>

      <div className="grid grid-cols-2 gap-4 mb-8">
        {characters.map((char, index) => (
          <button
            type="button"
            key={char.id}
            className={`relative border-2 rounded-lg p-4 cursor-pointer flex justify-center items-center h-32
              ${selected === String(char.id) ? 'border-black' : 'border-gray-300 dark:border-gray-600'}`}
            disabled={disabled}
            aria-pressed={selected === String(char.id)}
            onClick={() => handleSelect(char.id)}
          >
            {selected === String(char.id) && (
              <div className="absolute top-2 right-2 w-5 h-5 bg-black rounded-full flex items-center justify-center">
                <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="4" d="M5 13l4 4L19 7"></path></svg>
              </div>
            )}
            <Image
              src={char.displayImageUrl}
              alt={`캐릭터 ${characterName(char)}`}
              width={700}
              height={150}
              className="object-contain w-full h-full"
              loading={index < 2 ? "eager" : "lazy"}
              // priority={index < 2}
            />
          </button>
        ))}
      </div>
    </>
  );
};

export default CharacterSelection;
