Imports System.IO
Imports System.Text
Imports System.Text.Json
Imports System.Globalization
Imports System.Text.RegularExpressions

Public Class 编码进度_v6
    Private Shared ReadOnly ClockPattern As New Regex("^(?:(?<hours>[0-9]+):)?(?<minutes>[0-9]{1,2}):(?<seconds>[0-5][0-9](?:\.[0-9]+)?)$", RegexOptions.Compiled Or RegexOptions.CultureInvariant)
    Friend Shared Function 尝试解析秒(value As String, ByRef seconds As Double) As Boolean
        seconds = 0
        Dim raw = If(value, "").Trim()
        If raw = "" Then Return False
        Dim parsed As Double
        If Not Double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, parsed) Then
            Dim clock = ClockPattern.Match(raw)
            If Not clock.Success Then Return False
            Dim hours As Double
            If clock.Groups("hours").Success AndAlso Not Double.TryParse(clock.Groups("hours").Value, NumberStyles.None, CultureInfo.InvariantCulture, hours) Then Return False
            Dim minutes = Integer.Parse(clock.Groups("minutes").Value, CultureInfo.InvariantCulture)
            If minutes >= 60 AndAlso clock.Groups("hours").Success Then Return False
            parsed = hours * 3600 + minutes * 60 + Double.Parse(clock.Groups("seconds").Value, CultureInfo.InvariantCulture)
        End If
        If Not Double.IsFinite(parsed) OrElse parsed < 0 OrElse parsed >= TimeSpan.MaxValue.TotalSeconds Then Return False
        seconds = parsed
        Return True
    End Function
End Class
