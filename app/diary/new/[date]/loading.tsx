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
    <header className="flex h-14 items-center justify-between border-b bg-white/95 px-4 dark:border-gray-700 dark:bg-gray-900/95 max-xl:fixed max-xl:left-0 max-xl:right-0 max-xl:top-14 max-xl:z-20 xl:sticky xl:top-0 xl:z-20">
      <Placeholder className="h-6 w-6 rounded-full" />
      <h1 className="text-lg font-semibold text-black dark:text-white">일기 작성</h1>
      <Placeholder className="h-5 w-10 rounded" />
    </header>

    <main className="flex flex-grow flex-col overflow-y-auto px-4 pb-[calc(5.25rem_+_env(safe-area-inset-bottom))] pt-[4.5rem] xl:p-4">
      <div aria-hidden="true" className="flex items-center space-x-3 pb-2">
        <Placeholder className="h-16 w-16 flex-shrink-0 rounded-md border-2 border-dashed border-gray-300 bg-transparent sm:h-20 sm:w-20 md:h-24 md:w-24 dark:border-gray-600" />
        <Placeholder className="h-16 w-16 flex-shrink-0 rounded-md border-2 border-dashed border-gray-300 bg-transparent sm:h-20 sm:w-20 md:h-24 md:w-24 dark:border-gray-600" />
        <Placeholder className="h-16 flex-grow rounded-md sm:h-20 md:h-24" />
      </div>

      <div aria-hidden="true" className="my-4 flex items-center gap-2">
        <Placeholder className="h-8 w-8 rounded-full" />
        <Placeholder className="h-4 w-20" />
        <span className="flex-grow" />
        <Placeholder className="h-4 w-16" />
      </div>

      <div aria-hidden="true" className="mb-4 flex items-center">
        <Placeholder className="h-8 w-28 rounded" />
      </div>

      <div aria-hidden="true" className="min-h-36 w-full rounded-md border-2 border-gray-200 dark:border-gray-700" />
    </main>
  </div>
);

export default DiaryCreateLoading;
