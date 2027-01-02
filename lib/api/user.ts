import type { AuthSession } from '@/lib/auth/sessionCoordinator';
import { isCurrentAccountSession } from '@/lib/auth/tokenManager';
import { CanceledError } from 'axios';
import {
  UserProfileResponseDTO,
  NicknameAvailabilityResponseDTO,
  UpdateProfileResponseDTO,
  UpdateProfilePayload,
} from '@/types/profile';
import api from './api';

export const getUserProfile = async (
  userId: string,
): Promise<UserProfileResponseDTO> => {
  const response = await api.get(`/users/${userId}`);
  return response.data;
};

export const checkNicknameAvailability = async (
  nickname: string,
): Promise<NicknameAvailabilityResponseDTO> => {
  const response = await api.get(`/users/nickname/availability`, {
    params: { nickname },
  });
  return response.data;
};


export const updateUserProfile = async (
  data: UpdateProfilePayload,
  owner: { userId: string; session: AuthSession },
): Promise<UpdateProfileResponseDTO> => {
  if (!isCurrentAccountSession(owner.session, owner.userId)) throw new CanceledError();
  const { token, ...stamp } = owner.session;
  const response = await api.patch('/users/profile', data, {
    authSession: stamp,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!isCurrentAccountSession(owner.session, owner.userId)) throw new CanceledError();
  return response.data;
};

// FCM 토큰을 서버에 등록하는 함수
export const registerFCMToken = async (userId: string, token: string, deviceId: string, session: AuthSession) => {
  const { token: accessToken, ...stamp } = session;
  const response = await api.post('/fcm', { userId, token, deviceId }, {
    authSession: stamp, expectedDeviceId: deviceId,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return response.data;
};
