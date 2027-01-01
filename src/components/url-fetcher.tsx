"use client"

import { useState } from "react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Globe, Loader2, AlertCircle } from "lucide-react"
import toast from "react-hot-toast"

interface UrlFetcherProps {
  onOGTagsFetched: (html: string) => void
}

export function UrlFetcher({ onOGTagsFetched }: UrlFetcherProps) {
  const [url, setUrl] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchUrl = async () => {
    if (!url.trim()) {
      toast.error("Please enter a URL")
      return
    }

    try {
      const parsedUrl = new URL(url.trim())
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        setError("Only HTTP and HTTPS URLs are supported.")
        return
      }
    } catch {
      setError("Please enter a valid URL (include http:// or https://)")
      return
    }

    setLoading(true)
    setError(null)

    try {
      const response = await fetch("/api/fetch-url", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url: url.trim() }),
      })

      const data = await response.json().catch(() => ({}))

      if (!response.ok) {
        throw new Error(data.error || `Request failed with status ${response.status}`)
      }

      if (typeof data.html !== "string" || !data.html) {
        throw new Error("The website did not return HTML content.")
      }

      onOGTagsFetched(data.html)
      if (typeof data.url === "string") {
        setUrl(data.url)
      }
      toast.success("OG tags fetched successfully!")
    } catch (fetchError) {
      const message =
        fetchError instanceof Error ? fetchError.message : "Unable to fetch this URL."
      setError(message)
      toast.error("Failed to fetch URL")
    } finally {
      setLoading(false)
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !loading) {
      event.preventDefault()
      void fetchUrl()
    }
  }

  const loadDemoContent = () => {
    const demoOGTags = `<meta property="og:url" content="https://github.com">
<meta property="og:site_name" content="GitHub">
<meta property="og:title" content="GitHub: Let's build from here">
<meta property="og:description" content="GitHub is where over 100 million developers shape the future of software, together. Contribute to the open source community, manage Git repositories, and review code like a pro.">
<meta property="og:image" content="https://github.githubassets.com/images/modules/site/social-cards/github-social.png">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@github">
<meta name="twitter:title" content="GitHub: Let's build from here">
<meta name="twitter:description" content="GitHub is where over 100 million developers shape the future of software, together. Contribute to the open source community, manage Git repositories, and review code like a pro.">
<meta name="twitter:image" content="https://github.githubassets.com/images/modules/site/social-cards/github-social.png">
<meta name="twitter:image:alt" content="GitHub social card">`

    onOGTagsFetched(demoOGTags)
    setUrl("https://github.com")
    setError(null)
    toast.success("Demo OG tags loaded!")
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center space-x-2">
          <Globe className="h-5 w-5" />
          <span>URL Fetcher</span>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Enter a URL to fetch and analyze its Open Graph tags
        </p>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="flex space-x-2">
          <Input
            type="url"
            placeholder="https://example.com"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={handleKeyDown}
            disabled={loading}
            className="flex-1"
          />
          <Button onClick={() => void fetchUrl()} disabled={loading || !url.trim()}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Fetch"}
          </Button>
        </div>

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-1 text-xs text-muted-foreground">
          <p>
            <Badge variant="secondary" className="mr-2">Protected fetch</Badge>
            Requests are validated and fetched through the server-side URL checker.
          </p>
          <p className="ml-20">
            Local and private network addresses are blocked, including redirect destinations.
          </p>
        </div>

        <div className="space-y-4 border-t pt-4">
          <div>
            <p className="mb-2 text-sm font-medium">Try Demo Mode:</p>
            <Button
              variant="outline"
              size="sm"
              onClick={loadDemoContent}
              disabled={loading}
              className="w-full"
            >
              Load Demo OG Tags (GitHub.com)
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">
              See how the fetcher works with sample GitHub OG tags
            </p>
          </div>

          <div>
            <p className="mb-2 text-sm font-medium">Popular Examples:</p>
            <div className="flex flex-wrap gap-2">
              {[
                "https://github.com",
                "https://vercel.com",
                "https://nextjs.org",
                "https://tailwindcss.com",
              ].map((exampleUrl) => (
                <Button
                  key={exampleUrl}
                  variant="outline"
                  size="sm"
                  onClick={() => setUrl(exampleUrl)}
                  disabled={loading}
                  className="text-xs"
                >
                  {exampleUrl.replace("https://", "")}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
