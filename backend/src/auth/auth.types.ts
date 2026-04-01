export interface AuthPayload {
  store_id: string;
  owner_email?: string;
  iat: number;
  exp: number;
}

