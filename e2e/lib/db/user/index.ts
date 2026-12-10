export async function selectUserByEmail(pool, email: string) {
        const query = {
                text: 'SELECT id, email FROM auth_user WHERE email = $1',
                values: [email],
        };

        const result = await pool.query(query);

        if (result.rows.length === 0) {
                throw new Error(`User with email ${email} not found`);
        }

        // Assuming there's only one user with the given email
        return result.rows[0];
}

// Self-service signups start unapproved and cannot call LLM endpoints.
// Approve the test user once the signup request has created it.
export async function approveUser(pool, email: string, timeout = 15000) {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
                const result = await pool.query(
                        'UPDATE auth_user SET is_approved = true WHERE email = $1',
                        [email],
                );
                if (result.rowCount === 1) {
                        return;
                }
                await new Promise((resolve) => setTimeout(resolve, 200));
        }
        throw new Error(`User with email ${email} was not created within ${timeout}ms`);
}
