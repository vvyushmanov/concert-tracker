import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { jsonFrom } from '@/lib/requestInput';
import { listedUsers } from '@/lib/spotify/account';
import { addUser, usernameProblem } from '@/lib/users';
import bcrypt from 'bcryptjs';

/**
 * GET /api/admin/users
 * List all users (admin only)
 */
export async function GET() {
  const session = await auth();
  
  if (!session || session.user.role !== 'ADMIN') {
    return new Response('Forbidden', { status: 403 });
  }

  try {
    const users = await prisma.user.findMany({
      select: {
        id: true,
        username: true,
        role: true,
        createdAt: true,
        updatedAt: true,
        // Don't send hashed password
        _count: {
          select: {
            settings: true,
            concerts: true,
            artists: true,
            activeCountries: true,
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    const listed = await listedUsers();
    return Response.json(users.map((user) => ({ ...user, spotifyListed: listed.has(user.id) })));
  } catch (error) {
    console.error('Error fetching users:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}

/**
 * POST /api/admin/users
 * Create a new user (admin only)
 */
export async function POST(request: Request) {
  const session = await auth();
  
  if (!session || session.user.role !== 'ADMIN') {
    return new Response('Forbidden', { status: 403 });
  }

  try {
    const { username, password, role } = (await jsonFrom(request)) ?? {};

    // Validation
    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return Response.json(
        { error: 'Username and password are required' },
        { status: 400 }
      );
    }

    const problem = usernameProblem(username);
    if (problem) {
      return Response.json({ error: problem }, { status: 400 });
    }

    if (password.length < 6) {
      return Response.json(
        { error: 'Password must be at least 6 characters' },
        { status: 400 }
      );
    }

    if (role && role !== 'USER' && role !== 'ADMIN') {
      return Response.json(
        { error: 'Role must be USER or ADMIN' },
        { status: 400 }
      );
    }

    // Check if username already exists
    const existingUser = await prisma.user.findUnique({
      where: { username }
    });

    if (existingUser) {
      return Response.json(
        { error: 'Username already exists' },
        { status: 409 }
      );
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user
    const now = Math.floor(Date.now() / 1000);
    const newUser = await prisma.$transaction((tx) => addUser(tx, { username, hashedPassword, role: role || 'USER' }, now));

    // Log the creation
    await prisma.settingAuditLog.create({
      data: {
        userId: parseInt(session.user.id),
        username: session.user.username,
        key: 'USER_MANAGEMENT',
        oldValue: null,
        newValue: `Created user: ${username} with role: ${role || 'USER'}`,
        createdAt: now
      }
    });

    return Response.json(newUser, { status: 201 });
  } catch (error) {
    console.error('Error creating user:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}
