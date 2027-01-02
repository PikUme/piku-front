'use client';

import SignupForm from '@/components/auth/SignupForm';
import CharacterSelection from '@/components/auth/CharacterSelection';
import { AuthFormProps } from '@/types/auth';
import type { FixedCharacter } from '@/lib/api/character';
import { useSignupCharacters } from '@/lib/api/useSignupCharacters';

const DesktopView = ({
  handleChange,
  values,
  handleSubmit,
  isLoading,
  isSubmitting = false,
  isEmailVerified,
  isVerificationSent,
  handleSendVerification,
  handleVerifyCode,
  verificationMessage,
  agreements,
  handleAgreeAllChange,
  handleAgreementChange,
  errors,
  emailDomains,
  isSendingVerification,
  isVerifyingCode,
  resendSeconds,
  codeSeconds,
  canReserveNickname,
  handleReserveNickname,
  isReservingNickname,
  isNicknameReserved,
  nicknameReservationError,
  isReservationUncertain,
  onCharacterSelected,
}: AuthFormProps & { isSubmitting?: boolean; onCharacterSelected: (character: FixedCharacter) => void }) => {
  const characters = useSignupCharacters();
  const isAgreed = agreements.terms && agreements.privacy;

  return (
    <div className="grid md:grid-cols-2 gap-16 w-full items-start">
      <div className="h-full">
        <SignupForm
          handleChange={handleChange}
          values={values}
          isEmailVerified={isEmailVerified}
          isVerificationSent={isVerificationSent}
          handleSendVerification={handleSendVerification}
          handleVerifyCode={handleVerifyCode}
          verificationMessage={verificationMessage}
          agreements={agreements}
          handleAgreeAllChange={handleAgreeAllChange}
          handleAgreementChange={handleAgreementChange}
          errors={errors}
          emailDomains={emailDomains}
          isSendingVerification={isSendingVerification}
          isLoading={isLoading}
          isSubmitting={isSubmitting}
          isVerifyingCode={isVerifyingCode}
          resendSeconds={resendSeconds}
          codeSeconds={codeSeconds}
          canReserveNickname={canReserveNickname}
          handleReserveNickname={handleReserveNickname}
          isReservingNickname={isReservingNickname}
          isNicknameReserved={isNicknameReserved}
          nicknameReservationError={nicknameReservationError}
          isReservationUncertain={isReservationUncertain}
        />
      </div>
      <div className="flex flex-col h-full">
        <div className="flex-grow">
          <CharacterSelection handleChange={handleChange} values={values} disabled={isSubmitting} onCharacterSelected={onCharacterSelected} characters={characters.data ?? []} />
          {characters.isError && <button type="button" onClick={() => characters.refetch()}>캐릭터 다시 불러오기</button>}
        </div>
        <div className="pt-6">
          <button
            onClick={handleSubmit}
            className="w-full bg-black dark:bg-gray-200 text-white dark:text-black py-3 rounded-full text-lg font-semibold disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-900 dark:hover:bg-gray-400 cursor-pointer"
            disabled={isLoading || !isNicknameReserved || isReservationUncertain || !values.character || !isEmailVerified || !isAgreed || !!errors?.email || !!errors?.password || !!errors?.passwordConfirm}
          >
            {isLoading ? '가입 중...' : '회원 가입'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default DesktopView;
