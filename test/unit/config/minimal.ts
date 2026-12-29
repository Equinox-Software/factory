/** A config document that names the Forgejo server every config needs, plus what the test is about. */
export function configText({ forgejo, ...rest }: { forgejo?: object; [key: string]: unknown }): string {
  return JSON.stringify({ forgejo: { url: "https://git.example.com", owner: "acme", ...forgejo }, ...rest });
}
