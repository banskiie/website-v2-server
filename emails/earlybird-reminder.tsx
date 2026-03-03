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

const EarlyBirdReminderEmail = ({
    entries,
    tournament,
}: {
    entries?: IEntry[]
    tournament?: ITournament
}) => {
    // Get the early bird deadline from tournament dates
    const earlyBirdDeadline = tournament?.dates?.earlyBirdPaymentEnd
    const registrationEnd = tournament?.dates?.registrationPaymentEnd

    // Format the deadline date
    const formattedDeadline = earlyBirdDeadline
        ? new Date(earlyBirdDeadline).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        })
        : registrationEnd
            ? new Date(registrationEnd).toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
            })
            : 'End of Day Today'

    // Check if entry is still within early bird period
    const isStillEarlyBird = (entry: IEntry) => {
        return entry.isEarlyBird && entry.earlyBirdExpiryDate > new Date()
    }

    // Filter to only show entries that are still in early bird status
    const pendingEarlyBirdEntries = entries?.filter(isStillEarlyBird) || []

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
                                    <span className="text-2xl font-bold mb-2 text-warning">
                                        ⚠️ Early Bird Payment Reminder
                                    </span>
                                </Row>
                                <Row>
                                    <span className="text-sm">
                                        Complete your payment today to secure your early bird rate!
                                    </span>
                                </Row>
                            </Section>

                            <Section className="bg-warning/10 p-4 rounded border border-warning/30 text-center">
                                <Text className="font-bold text-lg m-0">
                                    Deadline: {formattedDeadline}
                                </Text>
                                <Text className="text-sm m-0 mt-1">
                                    {pendingEarlyBirdEntries.length} {pendingEarlyBirdEntries.length === 1 ? 'entry' : 'entries'} pending payment
                                </Text>
                            </Section>

                            <Text>Dear Player,</Text>
                            <Text>
                                This is a friendly reminder that your early bird payment for{" "}
                                <span className="font-bold">
                                    {tournament?.name || "Placeholder"}
                                </span>{" "}
                                is due today. To avoid losing your early bird rate,
                                please complete your payment before the deadline.
                            </Text>

                            {pendingEarlyBirdEntries.length > 0 ? (
                                <Section className="bg-white p-4 border border-dashed border-warning rounded">
                                    <Heading as="h3" className="text-lg font-bold mb-3">
                                        Your Early Bird Entries
                                    </Heading>
                                    {pendingEarlyBirdEntries.map((entry, index) => {
                                        const hasPlayer2 =
                                            entry?.player2Entry && entry?.event?.type === "DOUBLES"
                                                ? true
                                                : false
                                        const event = entry?.event

                                        return (
                                            <Section
                                                key={entry._id.toString()}
                                                className={index > 0 ? "mt-4 pt-4 border-t border-dashed border-gray-300" : ""}
                                            >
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
                                                            <span className="text-sm font-bold">Status:</span>{" "}
                                                            <span className="text-sm text-green-600 font-bold">
                                                                Early Bird Rate
                                                            </span>
                                                        </Column>
                                                        <Column className="w-1/2">
                                                            <span className="text-sm font-bold">Expires:</span>{" "}
                                                            <span className="text-sm text-warning">
                                                                {entry.earlyBirdExpiryDate
                                                                    ? new Date(entry.earlyBirdExpiryDate).toLocaleDateString()
                                                                    : formattedDeadline}
                                                            </span>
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
                                                </Section>
                                            </Section>
                                        )
                                    })}
                                </Section>
                            ) : (
                                <Section className="bg-green-50 p-4 border border-dashed border-green-500 rounded">
                                    <Text className="text-center text-green-700">
                                        ✓ All your entries are paid or no longer in early bird status.
                                    </Text>
                                </Section>
                            )}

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
                                    <li>Enter your <strong>Reference Number(s)</strong> as shown above</li>
                                    <li>Follow the payment instructions</li>
                                    <li>Upload your payment proof (if applicable)</li>
                                    <li>Wait for payment verification confirmation</li>
                                </ul>
                            </Section>

                            <Section>
                                <Text className="font-bold text-warning">
                                    ⚡ Important: If payment is not received by {formattedDeadline},
                                    your early bird rate will expire and your entry will be converted to regular rate.
                                </Text>
                            </Section>

                            <Section>
                                <Text>
                                    Need assistance? Contact our support team. We're here to help ensure
                                    your registration process goes smoothly.
                                </Text>
                                <Text>
                                    Don't miss out on your early bird savings - complete your payment today!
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
                                        This is an automated reminder. If you've already completed your payment,
                                        please disregard this message.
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