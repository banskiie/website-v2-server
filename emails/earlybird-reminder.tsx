import {
    Body,
    pixelBasedPreset,
    Tailwind,
    Img,
    Html,
    Head,
    Heading,
    Container,
    Font,
    Section,
    Text,
    Hr,
    Row,
    Column,
    Link,
} from "@react-email/components"
import type { IEntry } from "../src/types/entry.interface.js"
import type { ITournament } from "../src/types/tournament.interface.js"

interface EarlyBirdReminderEmailProps {
    entry: IEntry  // Required
    tournament: ITournament  // Required
    minutesLeft: number  // Required
    allEntries?: IEntry[]  // Optional with default
}

const EarlyBirdReminderEmail = ({
    entry,
    tournament,
    minutesLeft = 5,
    allEntries = [],
}: EarlyBirdReminderEmailProps) => {
    const hasPlayer2 = entry?.player2Entry && entry?.event?.type === "DOUBLES"

    // Format the expiry date
    const formattedExpiry = entry?.earlyBirdExpiryDate
        ? new Date(entry.earlyBirdExpiryDate).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        })
        : 'End of Day Today'

    // Get count of pending early bird entries for this tournament
    const pendingCount = allEntries.length || 1

    return (
        <Tailwind
            config={{
                presets: [pixelBasedPreset],
                theme: {
                    extend: {
                        colors: {
                            brand: "black",
                            primary: "#facc16",
                            link: "#3b82f6",
                            warning: "#dc2626",
                            urgent: "#b91c1c",
                        },
                    },
                },
            }}
        >
            <Html lang="en" className="bg-white">
                <Head>
                    <Font
                        fontFamily="Roboto"
                        fallbackFontFamily="Verdana"
                        webFont={{
                            url: "https://fonts.gstatic.com/s/roboto/v27/KFOmCnqEu92Fr1Mu4mxKKTU1Kg.woff2",
                            format: "woff2",
                        }}
                        fontWeight={400}
                        fontStyle="normal"
                    />
                </Head>
                <Body className="bg-gray-200 p-1">
                    <Container className="bg-slate-50 max-w-[640px]">
                        <Section className="text-center bg-primary/20 p-4 w-[640px]">
                            <Img
                                src="https://laundry-job-order.vercel.app/images/sportscenterlogo_emailsignature_black.png"
                                alt="C-ONE Badminton Challenge"
                                className="block w-full max-w-[280px] mx-auto object-contain"
                            />
                        </Section>
                        <Section className="p-5 gap-4 flex flex-col">
                            <Section className="text-center">
                                <Row>
                                    <span className="text-2xl font-bold mb-2 text-urgent">
                                        ⚠️ {minutesLeft} MINUTE WARNING!
                                    </span>
                                </Row>
                                <Row>
                                    <span className="text-sm">
                                        Your early bird rate expires in {minutesLeft} minute{minutesLeft !== 1 ? 's' : ''}!
                                    </span>
                                </Row>
                            </Section>

                            <Section className="bg-urgent/10 p-4 rounded border border-urgent/30 text-center">
                                <Text className="font-bold text-lg m-0">
                                    ⏰ Time Left: {minutesLeft} minute{minutesLeft !== 1 ? 's' : ''}
                                </Text>
                                <Text className="text-sm m-0 mt-1">
                                    Deadline: {formattedExpiry}
                                </Text>
                                <Text className="text-sm m-0 mt-2 font-bold text-urgent">
                                    {pendingCount} {pendingCount === 1 ? 'entry' : 'entries'} pending payment
                                </Text>
                            </Section>

                            <Text>Dear Player,</Text>
                            <Text>
                                This is an <span className="font-bold text-urgent">URGENT reminder</span> that your early bird payment for{" "}
                                <span className="font-bold">
                                    {tournament?.name || "Placeholder"}
                                </span>{" "}
                                will expire in <span className="font-bold">{minutesLeft} minute{minutesLeft !== 1 ? 's' : ''}</span>.
                                Complete your payment now to secure your early bird rate!
                            </Text>

                            <Section className="bg-white p-4 border-2 border-urgent border-dashed rounded">
                                <Heading as="h3" className="text-lg font-bold mb-3">
                                    ⚡ Your Entry - Action Required Now!
                                </Heading>

                                <Section className="bg-urgent/5 p-3 rounded">
                                    <Row>
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Entry #:</span>{" "}
                                            <span className="text-sm">{entry?.entryNumber || "Placeholder"}</span>
                                        </Column>
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Event:</span>{" "}
                                            <span className="text-sm">{entry?.event?.name || "Placeholder"} ({entry?.event?.type || "SINGLES"})</span>
                                        </Column>
                                    </Row>

                                    <Row className="mt-2">
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Rate:</span>{" "}
                                            <span className="text-sm font-bold text-green-600">
                                                Early Bird
                                            </span>
                                        </Column>
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Amount:</span>{" "}
                                            <span className="text-sm font-bold">
                                                ₱{entry?.transactions?.[entry.transactions.length - 1]?.pendingAmount?.toLocaleString() || '0'}
                                            </span>
                                        </Column>
                                    </Row>

                                    <Row className="mt-2">
                                        <span className="text-sm font-bold">Expires in:</span>{" "}
                                        <span className="text-sm font-bold text-urgent">
                                            {minutesLeft} minute{minutesLeft !== 1 ? 's' : ''}
                                        </span>
                                    </Row>

                                    <Row className="mt-2">
                                        <span className="text-sm font-bold">Players:</span>
                                    </Row>
                                    <Row>
                                        <span className="text-sm">
                                            • {entry?.player1Entry
                                                ? `${entry.player1Entry.lastName}, ${entry.player1Entry.firstName}`
                                                : "Placeholder"}
                                            {tournament?.settings?.hasFreeJersey && entry?.player1Entry?.jerseySize &&
                                                ` (Jersey: ${entry.player1Entry.jerseySize})`}
                                        </span>
                                    </Row>
                                    {hasPlayer2 && (
                                        <Row>
                                            <span className="text-sm">
                                                • {entry?.player2Entry
                                                    ? `${entry.player2Entry.lastName}, ${entry.player2Entry.firstName}`
                                                    : "Placeholder"}
                                                {tournament?.settings?.hasFreeJersey && entry?.player2Entry?.jerseySize &&
                                                    ` (Jersey: ${entry.player2Entry.jerseySize})`}
                                            </span>
                                        </Row>
                                    )}

                                    <Hr className="my-2" />

                                    <Row>
                                        <span className="text-sm">
                                            Reference No.:{" "}
                                            <span className="font-mono font-bold">
                                                {entry?.entryNumber || "Placeholder"}_{entry?.entryKey || "Placeholder"}
                                            </span>
                                        </span>
                                    </Row>
                                </Section>
                            </Section>

                            <Section className="bg-white p-4 border border-dashed border-urgent rounded">
                                <Heading as="h3" className="text-sm font-bold mb-2 text-urgent">
                                    ⚡ Immediate Action Required:
                                </Heading>
                                <ol className="list-decimal text-sm pl-5 m-0">
                                    <li className="mb-1">Click this link to pay now:{" "}
                                        <Link
                                            href="https://c-one.ph/sportscenter"
                                            className="text-link font-bold hover:underline"
                                        >
                                            Complete Payment
                                        </Link>
                                    </li>
                                    <li className="mb-1">Enter your Reference Number: <strong>{entry?.entryNumber}_{entry?.entryKey}</strong></li>
                                    <li className="mb-1">Complete the payment process immediately</li>
                                    <li>Upload your payment proof</li>
                                </ol>
                            </Section>

                            <Section>
                                <Text className="font-bold text-urgent text-center text-lg">
                                    ⚠️ AFTER {minutesLeft} MINUTE{minutesLeft !== 1 ? 'S' : ''}, YOUR RATE WILL INCREASE TO REGULAR PRICE!
                                </Text>
                            </Section>

                            <Section>
                                <Text>
                                    Need immediate assistance? Contact our support team right away.
                                    Don't lose your early bird savings!
                                </Text>
                            </Section>

                            <Section>
                                <Row>
                                    <span className="text-sm font-medium">Best regards,</span>
                                </Row>
                                <Row>
                                    <span className="text-sm font-bold">
                                        {tournament?.name || "Placeholder"} Team
                                    </span>{" "}
                                    🏸
                                </Row>
                            </Section>

                            <Hr />

                            <Section className="text-center">
                                <Img
                                    src="https://laundry-job-order.vercel.app/images/c_one_signature.png"
                                    alt="C-ONE Badminton Challenge"
                                    width="100"
                                    className="block mx-auto object-contain drop-shadow-lg my-1.5"
                                />
                                <Section className="mt-2">
                                    <span className="text-[0.65rem] text-slate-500 text-center block">
                                        © C-ONE 2026 | C-ONE Sports Center | Zone 1, Kauswagan,
                                        Cagayan de Oro City, Misamis Oriental
                                    </span>
                                    <span className="text-[0.65rem] text-slate-500 text-center block">
                                        This is an automated urgent reminder. Please complete your payment immediately.
                                    </span>
                                </Section>
                            </Section>
                        </Section>
                    </Container>
                </Body>
            </Html>
        </Tailwind>
    )
}

export default EarlyBirdReminderEmail