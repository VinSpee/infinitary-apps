import Foundation
import Testing
@testable import InfinitaryKit
import PhoneTestIdentity

/// INF-6342, the captain's choice setup-on-phone ("Bring the client file setup to the phone itself"): the phone's Google
/// row reads the computer's client facts and says what the computer's row says, in the same order. Data: integrations
/// views as a computer sends them (`inf:integrations:list`).
@Suite struct PhoneGoogleClientTests {
    private func view(_ json: String) throws -> PhoneIntegrations {
        try JSONDecoder().decode(PhoneIntegrations.self, from: Data(json.utf8))
    }

    private func row(health: String, client: String) throws -> (PhoneIntegrations.Client?, String) {
        let read = try view(#"{"integrations":[{"id":"google","kind":"google","name":"Google","account":"ada@example.com","health":"\#(health)","client":\#(client)}],"addable":[]}"#)
        return (read.integrations.first?.client, read.integrations.first?.health ?? "")
    }

    @Test func aComputerBeforeTheOwnClientSendsNoClientFacts() throws {
        let read = try view(#"{"integrations":[{"id":"google","kind":"google","name":"Google","account":"ada@example.com","health":"ok"}],"addable":[{"kind":"github","name":"GitHub"}]}"#)
        #expect(read.integrations.first?.client == nil)
        #expect(PhoneGoogleClientState.of(nil, health: "ok", computer: "Studio Mac") == nil)
    }

    @Test func aRetiringFactFromAComputerOnAnEarlierVersionIsReadAsNoState() throws {
        // A computer from before Infinitary's own client retired still sends it, and the phone ignores it.
        let (retiring, health) = try row(health: "ok", client: #"{"kept":false,"retiring":true}"#)
        #expect(retiring == PhoneIntegrations.Client(kept: false))
        #expect(PhoneGoogleClientState.of(retiring, health: health, computer: "Studio Mac") == nil)
    }

    @Test func aClientOutsidePersonalModeSaysWhenItStops() throws {
        // 2026-10-23 16:00 UTC, on the computer's clock in milliseconds.
        let (client, health) = try row(health: "ok", client: #"{"kept":true,"endsAt":1792771200000}"#)
        let state = try #require(PhoneGoogleClientState.of(client, health: health, computer: "Studio Mac"))
        #expect(state.words.hasPrefix("Stops "))
        #expect(state.words.count > "Stops ".count)
        #expect(state.nextWords == "Set up again")
    }

    @Test func aRefusedClientOutranksSignInAgainAndARefusedSignInShowsItsHealth() throws {
        let (refused, health) = try row(health: "needs_reauth", client: #"{"kept":true,"refused":"deleted_client"}"#)
        let state = try #require(PhoneGoogleClientState.of(refused, health: health, computer: "Studio Mac"))
        #expect(state.words == "Your Google client stopped")
        #expect(state.tone == .danger)
        #expect(state.nextWords == "Set up again")
        let (ended, endedHealth) = try row(health: "needs_reauth", client: #"{"kept":true,"endsAt":1792771200000}"#)
        #expect(PhoneGoogleClientState.of(ended, health: endedHealth, computer: "Studio Mac") == nil)
    }

    /// INF-7012's approved plan, piece 1: "A row line with a link appears when Google refuses an unmarked client or a
    /// service is off, on the computer and the phone. The row keeps its sign-in."
    @Test func googlesRefusalOfAnUnmarkedClientOpensItsPageAndOutranksWhenTheSignInStops() throws {
        let link = "https://console.cloud.google.com/auth/clients/582093176224-p8d0vq3hr5k1n6e2.apps.googleusercontent.com?project=582093176224"
        let (client, health) = try row(
            health: "ok", client: #"{"kept":true,"endsAt":1792771200000,"mcp":{"refused":"agent","link":"\#(link)"}}"#)
        let state = try #require(PhoneGoogleClientState.of(client, health: health, computer: "Studio Mac"))
        #expect(state.words == "Mark your client for agents")
        // INF-7536's plan, A7: the phone checks again itself on the way back, so no line sends the person to the computer.
        #expect(state.detail.hasSuffix("and save. Infinitary checks again when you come back."))
        #expect(state.tone == .warning)
        #expect(state.next == .open(try #require(URL(string: link))))
        #expect(state.nextWords == "Open Google Cloud")
    }

    /// INF-7536's ask, "what does this mean? it's unclear what i need to do": the row names what to turn on, what still
    /// works and the presses on Google's page, in the computer's words.
    @Test func aServiceTurnedOffNamesWhatToTurnOnWhatWorksAndWhatToPress() throws {
        let link = "https://console.cloud.google.com/flows/enableapi?apiid=drivemcp.googleapis.com,docsmcp.googleapis.com,sheetsmcp.googleapis.com&project=582093176224"
        let (three, health) = try row(health: "ok", client: #"{"kept":true,"mcp":{"refused":"service","off":["drive","docs","sheets"],"link":"\#(link)"}}"#)
        let state = try #require(PhoneGoogleClientState.of(three, health: health, computer: "Studio Mac"))
        #expect(state.words == "Turn on Drive, Docs and Sheets")
        #expect(state.detail == "Gmail, Calendar and Google Chat work. Drive, Docs and Sheets are switched off in your Google Cloud project. Press Turn on in Google Cloud, then Next and Enable on Google's page. Infinitary checks again when you come back.")
        #expect(state.next == .turnOn(try #require(URL(string: link))))
        #expect(state.nextWords == "Turn on in Google Cloud")
        let (older, _) = try row(health: "ok", client: #"{"kept":true,"mcp":{"refused":"service","services":["gmail","calendar"],"link":"\#(link)"}}"#)
        let two = try #require(PhoneGoogleClientState.of(older, health: health, computer: "Studio Mac"))
        #expect(two.words == "Turn on Gmail and Calendar")
        #expect(two.detail.hasPrefix("Drive, Docs, Sheets and Google Chat work. Gmail and Calendar are switched off"))
        let (four, _) = try row(health: "ok", client: #"{"kept":true,"mcp":{"refused":"service","off":["gmail","drive","docs","sheets"],"link":"\#(link)"}}"#)
        #expect(PhoneGoogleClientState.of(four, health: health, computer: "Studio Mac")?.words == "Turn on Google's services")
    }

    @Test func aRefusalLinkThatIsNotHttpsOpensNothing() throws {
        let (client, health) = try row(health: "ok", client: #"{"kept":true,"mcp":{"refused":"agent","link":"http://console.cloud.google.com/auth/clients"}}"#)
        #expect(PhoneGoogleClientState.of(client, health: health, computer: "Studio Mac") == nil)
    }

    /// The captain's answer 2a on INF-6447: "Keep Gmail and Calendar; Drive waits for a new sign-in". The row says so
    /// quietly, with Sign in again, below every warning.
    @Test func aSignInWithoutDriveSaysSoQuietlyWithSignInAgain() throws {
        let (client, health) = try row(health: "ok", client: #"{"kept":true,"withoutDrive":true}"#)
        let state = try #require(PhoneGoogleClientState.of(client, health: health, computer: "Studio Mac"))
        #expect(state.words == "Drive, Docs and Sheets not added")
        #expect(state.detail.hasPrefix("Your Google sign-in on Studio Mac leaves out Drive, Docs and Sheets."))
        #expect(state.tone == .quiet)
        #expect(state.next == .signInAgain)
        #expect(state.nextWords == "Sign in again")
        let (ending, _) = try row(health: "ok", client: #"{"kept":true,"endsAt":1792771200000,"withoutDrive":true}"#)
        #expect(PhoneGoogleClientState.of(ending, health: health, computer: "Studio Mac")?.tone == .warning)
    }

    /// Issue #1071: "one Google sign-in covers Chat too". One without Chat keeps the rest, and the row says so quietly.
    @Test func aSignInWithoutGoogleChatSaysSoQuietlyWithSignInAgain() throws {
        let (client, health) = try row(health: "ok", client: #"{"kept":true,"withoutChat":true}"#)
        let state = try #require(PhoneGoogleClientState.of(client, health: health, computer: "Studio Mac"))
        #expect(state.words == "Google Chat not added")
        #expect(state.detail.hasPrefix("Your Google sign-in on Studio Mac leaves out Google Chat."))
        #expect(state.tone == .quiet)
        #expect(state.next == .signInAgain)
        let link = "https://console.cloud.google.com/flows/enableapi"
        let (off, _) = try row(health: "ok", client: #"{"kept":true,"withoutChat":true,"mcp":{"refused":"service","off":["sheets"],"link":"\#(link)"}}"#)
        #expect(PhoneGoogleClientState.of(off, health: health, computer: "Studio Mac")?.detail.hasPrefix("Gmail, Calendar, Drive and Docs work. Sheets is") == true)
    }

    @Test func driveOffIsNamedFromTheOffList() throws {
        let link = "https://console.cloud.google.com/flows/enableapi?apiid=drivemcp.googleapis.com&project=582093176224"
        let (client, health) = try row(health: "ok", client: #"{"kept":true,"mcp":{"refused":"service","off":["drive"],"link":"\#(link)"}}"#)
        let state = try #require(PhoneGoogleClientState.of(client, health: health, computer: "Studio Mac"))
        #expect(state.words == "Turn on Drive")
        #expect(state.detail.hasPrefix("Gmail, Calendar, Docs, Sheets and Google Chat work. Drive is switched off in your Google Cloud project."))
    }

    /// INF-7536's plan, A4 on the phone, and its careful review: a phone that only reads cannot ask its computer to
    /// check, so pressing Google Cloud arms no return check and the row shows no refusal or keeps-checking line.
    @Test @MainActor func aPhoneThatOnlyReadsArmsNoReturnCheck() throws {
        let mac = JoinedMac(addresses: ["192.168.1.24:47321"], pin: "b8f1c3e0a9d24f7e8c6b5a4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f",
                            deviceID: "6F1D2C3B-4A59-4E8F-9B7A-1C2D3E4F5A6B", name: "Studio Mac")
        let session = ReadOnlySession(mac: mac, phone: try ScratchPhone.identity())
        #expect(!session.canChange)
        let google = PhoneGoogle(session: session)
        let shown = try view(#"{"integrations":[{"id":"google","kind":"google","name":"Google","account":"ada@example.com","health":"ok","client":{"kept":true,"mcp":{"refused":"agent","link":"https://console.cloud.google.com/auth/clients"}}}],"addable":[]}"#)
        google.pressedGoogleCloud(try #require(shown.integrations.first))
        #expect(!google.returning)
    }
}
