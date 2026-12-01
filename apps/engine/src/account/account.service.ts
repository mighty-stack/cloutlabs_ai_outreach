import { Injectable } from '@nestjs/common';
import { Problem } from '../common/problem';
import { Db } from '../db/db.service';

export interface MeView {
  id: string;
  email: string | null;
  full_name: string | null;
  is_staff: boolean;
  staff_role: string | null;
}

@Injectable()
export class AccountService {
  constructor(private readonly db: Db) {}

  async getMe(userId: string): Promise<MeView> {
    const user = await this.db.k
      .selectFrom('users')
      .select(['id', 'email', 'full_name', 'status'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user || user.status === 'deleted') throw Problem.notFound('user_not_found', 'This account no longer exists');

    const staff = await this.db.k
      .selectFrom('staff_members')
      .select('role')
      .where('user_id', '=', userId)
      .executeTakeFirst();

    return {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      is_staff: !!staff,
      staff_role: staff?.role ?? null,
    };
  }
}
