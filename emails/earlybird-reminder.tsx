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
    entry: IEntry
    tournament: ITournament
    minutesLeft: number
    hoursLeft?: number
    daysLeft?: number
    allEntries?: IEntry[]
    expiryTime?: string
    expiryDate?: string
    isFinalHour?: boolean
}

const EarlyBirdReminderEmail = ({
    entry,
    tournament,
    minutesLeft = 5,
    hoursLeft,
    daysLeft,
    allEntries = [],
    expiryTime = "11:59 PM",
    expiryDate,
    isFinalHour = false,
}: EarlyBirdReminderEmailProps) => {
    const hasPlayer2 = entry?.player2Entry && entry?.event?.type === "DOUBLES"

    const displayHours = hoursLeft ?? Math.floor(minutesLeft / 60);
    const displayDays = daysLeft ?? Math.floor(displayHours / 24);

    const formattedExpiry = expiryDate || (entry?.earlyBirdExpiryDate
        ? new Date(entry.earlyBirdExpiryDate).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
        })
        : 'End of Day Today')

    const getTimeRemainingText = () => {
        if (isFinalHour) {
            return `⚠️ FINAL HOUR - Expires today at ${expiryTime}!`;
        }
        if (displayDays > 0) {
            return `${displayDays} day${displayDays !== 1 ? 's' : ''} (until ${expiryTime})`;
        }
        if (displayHours > 0) {
            return `${displayHours} hour${displayHours !== 1 ? 's' : ''} (until ${expiryTime} today)`;
        }
        return `${minutesLeft} minute${minutesLeft !== 1 ? 's' : ''}`;
    };

    const pendingCount = allEntries.length || 1
    const timeRemainingText = getTimeRemainingText();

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
                                    <span className={`text-2xl font-bold mb-2 ${isFinalHour ? 'text-urgent' : 'text-warning'}`}>
                                        {isFinalHour ? '⚠️ FINAL HOUR WARNING! ⚠️' : `⏰ ${displayDays > 0 ? displayDays : displayHours} ${displayDays > 0 ? 'DAY' : 'HOUR'} WARNING!`}
                                    </span>
                                </Row>
                                <Row>
                                    <span className="text-sm">
                                        Your early bird rate {isFinalHour ? 'expires TODAY' : `expires in ${timeRemainingText}`}!
                                    </span>
                                </Row>
                            </Section>

                            <Section className={`p-4 rounded border text-center ${isFinalHour
                                ? 'bg-urgent/20 border-urgent'
                                : 'bg-warning/10 border-warning/30'
                                }`}>
                                <Text className="font-bold text-lg m-0">
                                    Time Left: {timeRemainingText}
                                </Text>
                                <Text className="text-sm m-0 mt-1">
                                    Expires: {formattedExpiry} at {expiryTime}
                                </Text>
                                <Text className={`text-sm m-0 mt-2 font-bold ${isFinalHour ? 'text-urgent' : 'text-warning'
                                    }`}>
                                    {pendingCount} {pendingCount === 1 ? 'entry' : 'entries'} pending payment
                                </Text>
                            </Section>

                            <Text>Dear Player,</Text>
                            <Text>
                                This is an <span className={`font-bold ${isFinalHour ? 'text-urgent' : 'text-warning'}`}>
                                    {isFinalHour ? 'URGENT FINAL' : 'IMPORTANT'} reminder
                                </span> that your early bird payment for{" "}
                                <span className="font-bold">
                                    {tournament?.name || "Placeholder"}
                                </span>{" "}
                                will expire in <span className="font-bold">{timeRemainingText}</span>.
                                Complete your payment now to secure your early bird rate!
                            </Text>

                            <Section className="bg-white p-4 border-2 border-dashed rounded ${
                                isFinalHour ? 'border-urgent' : 'border-warning'
                            }">
                                <Heading as="h3" className="text-lg font-bold mb-3">
                                    Your Entry - {isFinalHour ? 'Immediate Action Required!' : 'Action Required Now!'}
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
                                        <span className="text-sm font-bold">Expires:</span>{" "}
                                        <span className={`text-sm font-bold ${isFinalHour ? 'text-urgent' : 'text-warning'}`}>
                                            {formattedExpiry} at {expiryTime} ({timeRemainingText})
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

                            <Section className={`bg-white p-4 border border-dashed rounded ${isFinalHour ? 'border-urgent' : 'border-warning'
                                }`}>
                                <Heading as="h3" className={`text-sm font-bold mb-2 ${isFinalHour ? 'text-urgent' : 'text-warning'
                                    }`}>
                                    {isFinalHour ? '⚠️ IMMEDIATE ACTION REQUIRED - FINAL HOUR ⚠️' : 'Immediate Action Required:'}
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
                                <Text className={`font-bold text-center text-lg ${isFinalHour ? 'text-urgent' : 'text-warning'
                                    }`}>
                                    ⚠️ AFTER {isFinalHour ? 'THIS HOUR' : timeRemainingText.toUpperCase()}, YOUR RATE WILL REVERT TO REGULAR PRICE!
                                </Text>
                                {isFinalHour && (
                                    <Text className="font-bold text-center text-urgent text-base">
                                        THIS IS YOUR FINAL OPPORTUNITY TO SECURE THE EARLY BIRD RATE!
                                    </Text>
                                )}
                            </Section>

                            <Section>
                                <Text>
                                    {isFinalHour
                                        ? 'Need immediate assistance? Contact our support team RIGHT NOW. DO NOT LOSE YOUR EARLY BIRD SAVINGS!'
                                        : 'Need immediate assistance? Contact our support team right away. Don\'t lose your early bird savings!'
                                    }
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
                                        This is an automated {isFinalHour ? 'FINAL' : ''} urgent reminder. Please complete your payment immediately.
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