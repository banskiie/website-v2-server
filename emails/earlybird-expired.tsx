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
import type { IEvent } from "../src/types/event.interface.js"

interface EarlyBirdExpiredEmailProps {
    entry: IEntry
    event: IEvent
    tournament: ITournament
    previousAmount: number
    newAmount: number
    approvedDate: Date | null
    expiryDate: Date
    expiryTime?: string
}

const EarlyBirdExpiredEmail = ({
    entry,
    event,
    tournament,
    previousAmount = 0,
    newAmount = 0,
    approvedDate = null,
    expiryDate = new Date(),
    expiryTime = "11:59 PM"
}: EarlyBirdExpiredEmailProps) => {
    const hasPlayer2 = entry?.player2Entry && entry?.event?.type === "DOUBLES"

    const formattedApprovedDate = approvedDate
        ? new Date(approvedDate).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        })
        : 'N/A'

    const formattedExpiryDate = expiryDate
        ? new Date(expiryDate).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        })
        : 'N/A'

    const formattedExpiryWithTime = expiryDate
        ? new Date(expiryDate).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
        }) + ` at ${expiryTime}`
        : `N/A at ${expiryTime}`

    const amountDifference = newAmount - previousAmount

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
                            expired: "#6b7280",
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
                                    <span className="text-2xl font-bold mb-2 text-expired">
                                        ⏰ Early Bird Period Expired
                                    </span>
                                </Row>
                                <Row>
                                    <span className="text-sm">
                                        Your early bird rate expired on {formattedExpiryWithTime} and your entry has been updated.
                                    </span>
                                </Row>
                            </Section>

                            <Section className="bg-expired/10 p-4 rounded border border-expired/30 text-center">
                                <Text className="font-bold text-lg m-0">
                                    Amount Updated: ₱{previousAmount.toLocaleString()} → ₱{newAmount.toLocaleString()}
                                </Text>
                                <Text className="text-sm m-0 mt-1">
                                    {amountDifference > 0 ? `Additional ₱${amountDifference.toLocaleString()} due` : ''}
                                </Text>
                                <Text className="text-sm m-0 mt-2 text-expired">
                                    Expired at: {expiryTime} on {formattedExpiryDate.split(' at ')[0]}
                                </Text>
                            </Section>

                            <Text>Dear Player,</Text>
                            <Text>
                                Your early bird payment for{" "}
                                <span className="font-bold">
                                    {tournament?.name || "Placeholder"}
                                </span>{" "}
                                expired on <span className="font-bold">{formattedExpiryWithTime}</span>. Your entry has been automatically
                                updated to the regular rate.
                            </Text>

                            <Section className="bg-white p-4 border border-dashed border-expired rounded">
                                <Heading as="h3" className="text-lg font-bold mb-3">
                                    Entry Details - Updated
                                </Heading>

                                <Section className="bg-gray-50 p-3 rounded">
                                    <Row>
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Entry #:</span>{" "}
                                            <span className="text-sm">{entry?.entryNumber || "Placeholder"}</span>
                                        </Column>
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Event:</span>{" "}
                                            <span className="text-sm">{event?.name || "Placeholder"} ({event?.type || "SINGLES"})</span>
                                        </Column>
                                    </Row>

                                    <Row className="mt-2">
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Previous Rate:</span>{" "}
                                            <span className="text-sm line-through text-gray-500">
                                                ₱{previousAmount.toLocaleString()}
                                            </span>
                                        </Column>
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">New Rate:</span>{" "}
                                            <span className="text-sm font-bold text-expired">
                                                ₱{newAmount.toLocaleString()}
                                            </span>
                                        </Column>
                                    </Row>

                                    <Row className="mt-2">
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Approved:</span>{" "}
                                            <span className="text-sm">{formattedApprovedDate}</span>
                                        </Column>
                                        <Column className="w-1/2">
                                            <span className="text-sm font-bold">Expired:</span>{" "}
                                            <span className="text-sm text-expired">{formattedExpiryWithTime}</span>
                                        </Column>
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
                                    <Row className="mt-1">
                                        <span className="text-sm">
                                            Balance Due:{" "}
                                            <span className="font-bold text-expired">
                                                ₱{newAmount.toLocaleString()}
                                            </span>
                                        </span>
                                    </Row>
                                </Section>
                            </Section>

                            <Section className="bg-white p-4 border border-dashed border-gray-500 rounded">
                                <Heading as="h3" className="text-sm font-bold mb-2">
                                    What happens next?
                                </Heading>
                                <ul className="list-disc text-sm pl-5 m-0">
                                    <li>Your entry has been updated to the regular rate of <strong>₱{newAmount.toLocaleString()}</strong></li>
                                    <li>You can still complete your payment at the regular rate</li>
                                    <li>The early bird rate expired at <strong>{expiryTime}</strong> and is no longer available</li>
                                    <li>Please proceed with payment to secure your slot</li>
                                </ul>
                            </Section>

                            <Section className="bg-white p-4 border border-dashed border-gray-500 rounded">
                                <Heading as="h3" className="text-sm font-bold mb-2">
                                    How to Complete Your Payment:
                                </Heading>
                                <ul className="list-disc text-sm pl-5 m-0">
                                    <li>Visit our official page:{" "}
                                        <Link
                                            href="https://c-one.ph/sportscenter"
                                            className="text-link hover:underline"
                                        >
                                            C-ONE Sports Center
                                        </Link>
                                    </li>
                                    <li>Click on <strong>Check My Registration Status</strong></li>
                                    <li>Enter your <strong>Reference Number</strong> as shown above</li>
                                    <li>Complete the payment for the updated amount</li>
                                    <li>Upload your payment proof (if applicable)</li>
                                </ul>
                            </Section>

                            <Section>
                                <Text className="font-bold text-expired">
                                    ⚠️ Note: The early bird rate expired at {expiryTime} and is no longer valid for this entry.
                                    Please pay the regular rate of ₱{newAmount.toLocaleString()} to complete your registration.
                                </Text>
                            </Section>

                            <Section>
                                <Text>
                                    Need assistance? Contact our support team. We're here to help ensure
                                    your registration process goes smoothly.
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
                                        This is an automated notification about your entry status.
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

export default EarlyBirdExpiredEmail