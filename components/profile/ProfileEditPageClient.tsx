'use client';

import { useState, useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import ProfileEditClient from '@/components/profile/ProfileEditClient';
import { UserProfileResponseDTO } from '@/types/profile';
import useAuthStore from '@/components/store/authStore';
import { getUserProfile } from '@/lib/api/user';
import { getAuthSession } from '@/lib/auth/sessionCoordinator';
import { isCurrentAccountSession } from '@/lib/auth/tokenManager';

const subscribeToSession = (notify: () => void) => {
  window.addEventListener('piku-auth-session', notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener('piku-auth-session', notify);
    window.removeEventListener('storage', notify);
  };
};
const getSessionId = () => getAuthSession().id;
const getServerSessionId = () => 'anonymous';

const ProfileEditPageClient = () => {
  const router = useRouter();
  const { user } = useAuthStore();
  const sessionId = useSyncExternalStore(subscribeToSession, getSessionId, getServerSessionId);
  const [profile, setProfile] = useState<{ sessionId: string; data: UserProfileResponseDTO } | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const session = getAuthSession();
    const fetchProfile = async () => {
      if (user?.id && session.id === sessionId && isCurrentAccountSession(session, user.id)) {
        try {
          const data = await getUserProfile(user.id);
          const profileUserId = data.userId || data.id;
          if (active && isCurrentAccountSession(session, user.id) && profileUserId === user.id) {
            setProfile({ sessionId, data: { ...data, userId: profileUserId } });
          }
        } catch (error) {
          console.error('프로필 정보를 불러오는데 실패했습니다:', error);
          // TODO: 에러 처리 UI 추가
        } finally {
          if (active) setIsLoading(false);
        }
      } else {
        // 로그인 되어있지 않으면 로그인 페이지로 이동
        // authStore의 상태가 확정된 후에 실행하기 위해 user가 명시적으로 null일 때를 확인
        if (user === null) {
          router.replace('/login');
        }
      }
    };
    fetchProfile();
    return () => { active = false; };
  }, [user?.id, sessionId, router]);

  const Header = () => (
    <header className="sticky top-0 z-10 flex items-center justify-center p-4 border-b bg-white xl:hidden">
      <button onClick={() => router.back()} className="absolute left-4">
        <ChevronLeft className="w-6 h-6 cursor-pointer" />
      </button>
      <h1 className="text-lg font-semibold">프로필 편집</h1>
    </header>
  );

  if (isLoading || !profile || profile.sessionId !== sessionId || profile.data.userId !== user?.id) {
    return (
      <>
        <Header />
        <div className="flex items-center justify-center h-[calc(100vh-65px)]">
          <p>프로필 정보를 불러오는 중입니다...</p>
        </div>
      </>
    );
  }

  return (
    <>
      <Header />
      <ProfileEditClient key={sessionId} profileData={profile.data} />
    </>
  );
};

export default ProfileEditPageClient;
