#include <algorithm>
#include <iostream>
#include <vector>
int row() { std::cout << "R"; return 1; }
int col() { std::cout << "C"; return 0; }
int main() {
    const int x = 4;
    int a[2][x - 1] = {{1, x}, {2}};
    std::vector<std::vector<int>> b{{3, 4}, {5, 6}};
    int dp[2][2];
    dp[row()][col()] = a[row()][col()] + 1;
    dp[row()][col()] += b[row()][col()];
    dp[1][0] -= 1;
    dp[1][0] *= 3;
    dp[1][0] /= 2;
    dp[1][0] %= 7;
    dp[1][0] |= 4;
    dp[1][0] &= 6;
    dp[1][0] ^= 3;
    dp[1][0] <<= 1;
    dp[1][0] >>= 1;
    b[0][0] += dp[1][0];
    if (b[0][0] > 0 && a[0][2] == 0)
        b[0][1] = std::max(a[0][1], b[0][0]);
    std::cout << ' ' << dp[row()][col()] << ' ' << b[0][1] << '\n';
}
