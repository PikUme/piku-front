import { CalendarDays, Camera, ChevronDown, Sparkles } from 'lucide-react';
import DiaryCreateLoadingBackButton from '@/components/diary/DiaryCreateLoadingBackButton';

const Placeholder = ({ className }: { className: string }) => (
  <span
    aria-hidden="true"
    className={`block motion-safe:animate-pulse rounded bg-gray-200 dark:bg-gray-700 ${className}`}
  />
);

const DiaryCreateLoading = () => (
  <div
    role="status"
    aria-label="일기 작성 화면을 불러오는 중"
    data-testid="diary-create-loading"
    className="flex h-screen flex-col bg-white dark:bg-black"
  >
    <header className="flex h-14 items-center justify-between border-b bg-white/95 px-4 backdrop-blur dark:border-gray-700 dark:bg-gray-900/95 max-xl:fixed max-xl:left-0 max-xl:right-0 max-xl:top-14 max-xl:z-20 xl:sticky xl:top-0 xl:z-20">
      <DiaryCreateLoadingBackButton />
      <h1 className="text-lg font-semibold text-black dark:text-white">일기 작성</h1>
      <button
        type="button"
        disabled
        className="font-semibold text-blue-500 disabled:text-gray-400 dark:disabled:text-gray-600 cursor-pointer"
      >
        완료
      </button>
    </header>

    <main className="flex flex-grow flex-col overflow-y-auto px-4 pb-[calc(5.25rem_+_env(safe-area-inset-bottom))] pt-[4.5rem] text-black dark:text-white xl:p-4">
      <div className="flex items-center space-x-3 pb-2">
        <button
          type="button"
          disabled
          className="flex-shrink-0 w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 border-2 border-dashed rounded-md flex flex-col justify-center items-center text-gray-400 hover:bg-gray-100 cursor-pointer disabled:cursor-not-allowed disabled:bg-gray-200 dark:text-gray-500 dark:hover:bg-gray-800 dark:disabled:bg-gray-700 dark:border-gray-600"
        >
          <Sparkles className="w-5 h-5 sm:w-6 sm:h-6" />
          <span className="text-xs sm:text-sm mt-1">AI 사진</span>
          <span className="text-[11px] sm:text-xs">(횟수: ...)</span>
        </button>
        <button
          type="button"
          disabled
          className="flex-shrink-0 w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 border-2 border-dashed rounded-md flex flex-col justify-center items-center text-gray-400 hover:bg-gray-100 cursor-pointer disabled:cursor-not-allowed disabled:bg-gray-200 dark:text-gray-500 dark:hover:bg-gray-800 dark:disabled:bg-gray-700 dark:border-gray-600"
        >
          <Camera className="w-5 h-5 sm:w-6 sm:h-6" />
          <span className="text-xs sm:text-sm mt-1">사진 추가</span>
          <span className="text-[11px] sm:text-xs">(0장)</span>
        </button>
        <div aria-hidden="true" className="overflow-x-auto flex-grow" />
      </div>

      <div className="flex items-center my-4">
        <Placeholder className="mr-2 h-8 w-8 rounded-full" />
        <Placeholder className="h-4 w-16" />
        <div className="flex-grow" />
        <div aria-hidden="true" className="flex items-center space-x-1 text-sm">
          <Placeholder className="h-4 w-4 rounded-full" />
          <Placeholder className="h-4 w-10" />
        </div>
      </div>

      <div className="mb-4 flex items-center text-sm text-gray-500">
        <div aria-hidden="true" className="flex items-center gap-2 rounded-md px-2 py-1">
          <CalendarDays size={16} />
          <Placeholder className="h-5 w-40" />
          <ChevronDown size={16} />
        </div>
      </div>

      <div className="space-y-4 flex flex-col">
        <textarea
          disabled
          rows={5}
          placeholder="오늘의 하루를 기록해보세요..."
          className="w-full p-2 border-2 border-gray-200 dark:border-gray-700 bg-transparent focus:ring-0 placeholder-gray-400 dark:placeholder-gray-500 text-black dark:text-white flex-grow rounded-md resize-none"
        />
        <div className="flex min-h-5 items-center justify-between gap-4 text-sm">
          <span className="min-w-0 flex-1" aria-hidden="true" />
          <div className="shrink-0 text-gray-500">0/500</div>
        </div>
      </div>
    </main>
  </div>
);

export default DiaryCreateLoading;
