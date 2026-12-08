'use client';

import { X } from 'lucide-react';
import { useRouter } from 'next/navigation';

const DiaryCreateLoadingBackButton = () => {
  const router = useRouter();

  return (
    <button
      type="button"
      aria-label="닫기"
      onClick={() => router.back()}
      className="cursor-pointer dark:text-white"
    >
      <X size={24} />
    </button>
  );
};

export default DiaryCreateLoadingBackButton;
