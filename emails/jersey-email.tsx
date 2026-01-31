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

const JerseyEmail = ({
    jersey,
    player,
    tournament,
    entry,
}: {
    jersey?: any
    player?: any
    tournament?: any
    entry?: any
}) => {
    const hasPlayer2 = entry?.player2Entry && entry?.event?.type === "DOUBLES" ? true : false
    const jerseySize = jersey?.size || entry?.player1Entry?.jerseySize || "Not specified"
    const playerName = player
        ? `${player.firstName || ''} ${player.lastName || ''}`.trim()
        : entry?.player1Entry
            ? `${entry.player1Entry.firstName || ''} ${entry.player1Entry.lastName || ''}`.trim()
            : "Valued Player"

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
                                    <span className="text-2xl font-bold mb-2">
                                        Jersey Pending
                                    </span>
                                </Row>
                                <Row>
                                    <span className="text-sm">
                                        Your jersey is now Pending and waiting for your entry to be fully paid.
                                    </span>
                                </Row>
                            </Section>
                            <Text>
                                Dear Mr./Ms.{" "}
                                <strong>
                                    {playerName}
                                </strong>
                                {hasPlayer2 && (
                                    <span>
                                        {" "}
                                        and{" "}
                                        <strong>
                                            {entry?.player2Entry?.lastName || "Placeholder"},{" "}
                                            {entry?.player2Entry?.firstName || "Placeholder"}
                                        </strong>
                                    </span>
                                )}
                                ,
                            </Text>
                            <Text>
                                We are pleased to inform you that your jersey for the{" "}
                                <strong>{tournament?.name || "Placeholder"}</strong> is now Pending and waiting for your entry to be fully paid to proceed.
                            </Text>
                            <Text>
                                To proceed with jersey verification, please complete your
                                payment at your earliest convenience.
                            </Text>
                            <Section className="bg-white p-3 border border-dashed mb-4 bg-white border-gray-500 rounded text-sm">
                                <Row className="flex gap-2">
                                    <span className="block">
                                        Jersey Size:{" "}
                                        <span className="underline">
                                            {jerseySize === "XXS" ? "Double Extra Small" : jerseySize === "XS" ? "Extra Small" : jerseySize === "S" ? "Small" : jerseySize === "M" ? "Medium" : jerseySize === "L" ? "Large" : jerseySize === "XL" ? "Extra Large" : jerseySize === "2XL" ? "Double Extra Large" : jerseySize === "3XL" ? "3 Extra Large" : jerseySize === "4XL" ? "4 Extra Large" : "No Jersey"}
                                        </span>
                                    </span>
                                    <span className="block">
                                        Jersey Status:{" "}
                                        <span className="underline text-yellow-600 font-bold">
                                            PENDING
                                        </span>
                                    </span>
                                </Row>
                                <Hr />
                                <Text className="text-sm">
                                    <strong>Note:</strong> Your jersey will remain in <strong>Pending</strong> status until your tournament entry is fully paid. Once payment is confirmed, we will begin processing your jersey order.
                                </Text>
                                <Text className="text-sm mt-2">
                                    <strong className="text-red-700 underline underline-offset-2">Important Note:</strong> Only <strong>One Jersey per Player</strong>. Not per Entry.
                                </Text>
                            </Section>
                            <Text>
                                Below are your official registration details for your reference:
                            </Text>
                            <Section className="bg-white p-3 border border-dashed rounded text-sm">
                                <Row>
                                    Entry Number:{" "}
                                    <strong>{entry?.entryNumber || "Placeholder"}</strong>
                                </Row>
                                <Row>
                                    Entry Key: <strong>{entry?.entryKey || "Placeholder"}</strong>
                                </Row>
                                <Row>
                                    Tournament:{" "}
                                    <strong>{tournament?.name || "Placeholder"}</strong>
                                </Row>
                                <Row>
                                    Event: <strong>{entry?.event?.name || "Placeholder"}</strong>
                                </Row>
                                <Hr />
                                <Row>
                                    Club Name: <strong>{entry?.club || "Placeholder"}</strong>
                                </Row>
                                <Row>
                                    <Column>
                                        Player 1:{" "}
                                        <strong>
                                            {entry?.player1Entry
                                                ? `${entry.player1Entry.lastName}, ${entry.player1Entry.firstName}`
                                                : "Placeholder"}
                                        </strong>
                                    </Column>
                                </Row>
                                {tournament?.settings?.hasFreeJersey && (
                                    <Row>
                                        P1 Jersey Size:{" "}
                                        <strong>
                                            {" "}
                                            {entry?.player1Entry?.jerseySize || "Placeholder"}
                                        </strong>
                                    </Row>
                                )}
                                {hasPlayer2 && (
                                    <>
                                        <Row>
                                            Player 2:{" "}
                                            <strong>
                                                {entry?.player2Entry
                                                    ? `${entry.player2Entry.lastName}, ${entry.player2Entry.firstName}`
                                                    : "Placeholder"}
                                            </strong>
                                        </Row>
                                        {tournament?.settings?.hasFreeJersey && (
                                            <Row>
                                                P2 Jersey Size:{" "}
                                                <strong>
                                                    {entry?.player2Entry?.jerseySize || "Placeholder"}
                                                </strong>
                                            </Row>
                                        )}
                                    </>
                                )}
                                <Hr />
                                <Row>
                                    <Text className="text-center p-0 text">
                                        Reference No.<span className="text-red-600">*</span>
                                    </Text>
                                    <Heading className="text-2xl md:text-3xl font-black text-center text-gray-800 p-0">
                                        {entry?.entryNumber || "Placeholder"}_
                                        {entry?.entryKey || "Placeholder"}
                                    </Heading>
                                </Row>
                            </Section>
                            <Section>
                                <Text className="text-left text-slate-500 text-xs ">
                                    <span className="text-red-600">*</span> Note: This reference
                                    number will be required for payment processing, document
                                    uploads, and tracking your registration status.
                                </Text>
                            </Section>
                            <Section className="bg-white p-3 border border-dashed bg-white border-gray-500 rounded text-sm">
                                <span>To check your registration status:</span>
                                <ul className="list-disc text-sm pl-5 m-0 mt-1">
                                    <li>
                                        Visit our official page:{" "}
                                        <Link
                                            href="https://c-one.ph/sportscenter"
                                            className="text-link hover:underline"
                                        >
                                            C-ONE Sports Center
                                        </Link>
                                    </li>
                                    <li>
                                        Click on <strong>Check My Registration Status</strong>.
                                    </li>
                                    <li>
                                        Enter your <strong>Reference Number</strong>, as shown
                                        above.
                                    </li>
                                    <li>
                                        Click <strong>Submit</strong> to view your status.
                                    </li>
                                </ul>
                            </Section>
                            <Section>
                                <Text>
                                    Questions or need help? Contact our team. We're committed to
                                    quick support and a smooth {tournament?.name || "Placeholder"}{" "}
                                    experience.
                                </Text>
                                <Text>
                                    Thanks for registering for {tournament?.name || "Placeholder"}
                                    . See you on the court!
                                </Text>
                            </Section>
                            <Section>
                                <Row>
                                    <span className="text-sm font-medium">Best regards,</span>
                                </Row>
                                <Row>
                                    <span className="text-sm font-bold">
                                        {tournament?.name || "Placeholder"} Team
                                    </span> 🏸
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
                                        Confidential: This email may contain privileged information.
                                        If you are not the intended recipient, delete it and notify
                                        us. Do not copy, share, or use its contents.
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

export default JerseyEmail