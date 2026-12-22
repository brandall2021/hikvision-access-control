import { prisma } from "../db.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { env } from "../env.js";

export type Role = "ADMIN" | "OPERATOR" | "VIEWER";

export type SafeUser = {
  id: string;
  name: string;
  username: string;
  role: Role;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

// tokenVersion solo se usa para firmar/validar JWT; nunca se expone en respuestas.
export type AuthUser = SafeUser & { tokenVersion: number };

export function toSafeUser(user: any): SafeUser {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

async function findByUsername(username: string) {
  return prisma.user.findUnique({ where: { username } });
}

async function findById(id: string) {
  return prisma.user.findUnique({ where: { id } });
}

export async function findAuthUserById(id: string): Promise<AuthUser | null> {
  const user = await findById(id);
  return user ? { ...toSafeUser(user), tokenVersion: user.tokenVersion ?? 0 } : null;
}

export async function findSafeById(id: string): Promise<SafeUser | null> {
  const user = await findAuthUserById(id);
  return user ? toSafeUser(user) : null;
}

export type UserQuery = { q?: string; page: number; pageSize: number };

export async function listUsers(
  query: UserQuery,
): Promise<{ users: SafeUser[]; meta: { page: number; pageSize: number; total: number } }> {
  const where = query.q
    ? {
        OR: [
          { name: { contains: query.q, mode: "insensitive" as const } },
          { username: { contains: query.q, mode: "insensitive" as const } },
        ],
      }
    : undefined;
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: "asc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.user.count({ where }),
  ]);
  return {
    users: users.map(toSafeUser),
    meta: { page: query.page, pageSize: query.pageSize, total },
  };
}

export async function createUser(input: {
  name: string;
  username: string;
  password: string;
  role: Role;
  active?: boolean;
}): Promise<SafeUser> {
  const passwordHash = await hashPassword(input.password);
  const user = await prisma.user.create({
    data: {
      name: input.name,
      username: input.username,
      passwordHash,
      role: input.role,
      active: input.active ?? true,
    },
  });
  return toSafeUser(user);
}

export async function updateUser(
  id: string,
  input: {
    name?: string;
    username?: string;
    password?: string;
    role?: Role;
    active?: boolean;
  },
): Promise<SafeUser> {
  const data: any = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.username !== undefined) data.username = input.username;
  if (input.role !== undefined) data.role = input.role;
  if (input.active !== undefined) data.active = input.active;
  if (input.password !== undefined) {
    data.passwordHash = await hashPassword(input.password);
  }
  // Invalidación atómica: el cambio y el bump ocurren en la misma escritura.
  if (input.password !== undefined || input.role !== undefined || input.active !== undefined) {
    data.tokenVersion = { increment: 1 };
  }
  const user = await prisma.user.update({ where: { id }, data });
  return toSafeUser(user);
}

export async function bumpTokenVersion(userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { tokenVersion: { increment: 1 } },
  });
}

export async function deleteUser(id: string): Promise<void> {
  await bumpTokenVersion(id);
  await prisma.user.delete({ where: { id } });
}

export async function authenticate(username: string, password: string): Promise<AuthUser | null> {
  const user = await findByUsername(username);
  if (!user || !user.active) return null;
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) return null;
  return { ...toSafeUser(user), tokenVersion: user.tokenVersion ?? 0 };
}

export async function seedAdminIfNone(): Promise<void> {
  const existing = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  if (existing) return;
  let password = env.ADMIN_INITIAL_PASSWORD;
  if (!password) {
    if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") {
      throw new Error("ADMIN_INITIAL_PASSWORD is required when no administrator exists");
    }
    password = "admin123";
    console.warn(
      "[auth] Seeded development-only default admin (admin/admin123). Set ADMIN_INITIAL_PASSWORD to override.",
    );
  }
  await createUser({
    name: "Administrator",
    username: "admin",
    password,
    role: "ADMIN",
    active: true,
  });
  if (env.ADMIN_INITIAL_PASSWORD) {
    console.warn("[auth] Seeded initial admin user 'admin' from ADMIN_INITIAL_PASSWORD.");
  }
}
